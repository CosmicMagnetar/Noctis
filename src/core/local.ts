import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { arch, cpus, platform, totalmem } from 'node:os';
import { dirname, join } from 'node:path';
import type { KaizenConfig } from './config.js';
import { capture, which } from './exec.js';
import { kaizenHome } from './ledger.js';

/**
 * Local models, whatever runs them: Ollama, llama.cpp's server, LM Studio, MLX (mlx_lm.server),
 * vLLM, or any OpenAI-compatible server the person names. Noctis detects the hardware and the servers,
 * tests each model on the jobs it would give it (tool calls, JSON, routing), and assigns roles by the
 * results, not by name. Research basis: reports/Adaptive agent harness design.md (small models are
 * reliable for routing, classification, JSON and summaries; multi-file work stays with cloud agents).
 */

export interface Hardware {
  platform: string;
  arch: string;
  totalGB: number;
  appleSilicon: boolean;
  chip?: string;
  gpus: Array<{ name: string; vramGB: number }>;
  /** Memory a model can realistically use: most of unified memory on Apple Silicon, VRAM on NVIDIA, half of RAM on CPU. */
  modelGB: number;
  tier: '≤8GB' | '16GB' | '24–32GB' | '48–64GB' | '96GB+';
}

export async function detectHardware(): Promise<Hardware> {
  const totalGB = Math.round(totalmem() / 2 ** 30);
  const appleSilicon = platform() === 'darwin' && arch() === 'arm64';
  let chip = cpus()[0]?.model;
  if (platform() === 'darwin') chip = (await capture('sysctl', ['-n', 'machdep.cpu.brand_string'], { timeoutMs: 3_000 }).catch(() => undefined))?.stdout.trim() || chip;
  const gpus: Hardware['gpus'] = [];
  if (await which('nvidia-smi')) {
    const r = await capture('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'], { timeoutMs: 5_000 }).catch(() => undefined);
    for (const line of r?.stdout.split('\n') ?? []) {
      const [name, mb] = line.split(',').map((s) => s.trim());
      if (name && Number(mb)) gpus.push({ name, vramGB: Math.round(Number(mb) / 1024) });
    }
  }
  const vram = gpus.reduce((a, g) => a + g.vramGB, 0);
  const modelGB = appleSilicon ? Math.floor(totalGB * 0.66) : vram ? vram : Math.floor(totalGB / 2);
  return { platform: platform(), arch: arch(), totalGB, appleSilicon, chip, gpus, modelGB, tier: tierOf(modelGB) };
}

export function tierOf(gb: number): Hardware['tier'] {
  return gb <= 10 ? '≤8GB' : gb <= 20 ? '16GB' : gb <= 40 ? '24–32GB' : gb <= 80 ? '48–64GB' : '96GB+';
}

/** What to run at each tier, as of Nov 2026 (vendor-reported scores; confirm with `noctis local test`). */
export const TIER_ADVICE: Record<Hardware['tier'], string> = {
  '≤8GB': 'a 3–4B model (e.g. qwen3.5:4b; Q8 if it fits, since Q4 hurts small models at tool calls) for routing, classifying and JSON only; a 9B at Q4 needs about 6 GB free; all coding stays with cloud agents',
  '16GB': 'gpt-oss-20b or a 30B-A3B mixture-of-experts at Q3–Q4 for routing, summaries and small single-file fixes',
  '24–32GB': 'a 27B model at Q4–Q8 (e.g. Qwen3.6-27B) for routing, summaries and small single-file fixes; Q8 keeps tool calling intact',
  '48–64GB': 'an 80B mixture-of-experts coder at Q4 (e.g. Qwen3-Coder-Next) for small, checked worker parts; multi-file work stays in the cloud',
  '96GB+': 'the largest open coder that fits at Q8, as a checked worker for single-file parts and a private fallback when cloud agents are out',
};

export interface LocalServer {
  /** OpenAI-compatible base URL, ending in /v1. */
  url: string;
  runtime: 'ollama' | 'llama.cpp' | 'lmstudio' | 'mlx' | 'vllm' | 'custom';
  models: string[];
}

const KNOWN: Array<{ url: string; runtime: LocalServer['runtime'] }> = [
  { url: 'http://127.0.0.1:11434/v1', runtime: 'ollama' },
  { url: 'http://127.0.0.1:1234/v1', runtime: 'lmstudio' },
  { url: 'http://127.0.0.1:8080/v1', runtime: 'llama.cpp' }, // llama-server and mlx_lm.server both default here
  { url: 'http://127.0.0.1:8000/v1', runtime: 'vllm' },
];

/** Servers that answer /v1/models, from the usual ports plus config `local.endpoints` and KAIZEN_LOCAL_ENDPOINTS (comma-separated). */
export async function detectServers(config?: Pick<KaizenConfig, 'local'>, timeoutMs = 800, urls: string[] = []): Promise<LocalServer[]> {
  const extra = [...urls, ...Object.values(config?.local?.endpoints ?? {}), ...(process.env.KAIZEN_LOCAL_ENDPOINTS?.split(',').map((s) => s.trim()).filter(Boolean) ?? [])];
  const all = [...KNOWN, ...extra.map((url) => ({ url: url.replace(/\/$/, '').replace(/(?<!\/v1)$/, '/v1'), runtime: 'custom' as const }))];
  const seen = new Set<string>();
  const found = await Promise.all(
    all.filter((s) => !seen.has(s.url) && seen.add(s.url)).map(async (s): Promise<LocalServer | undefined> => {
      try {
        const r = await fetch(`${s.url}/models`, { signal: AbortSignal.timeout(timeoutMs) });
        if (!r.ok) return undefined;
        const j = (await r.json()) as { data?: Array<{ id: string; owned_by?: string }> };
        const models = (j.data ?? []).map((m) => m.id).filter(Boolean);
        const owner = j.data?.[0]?.owned_by ?? '';
        let runtime = s.runtime;
        if (owner === 'llamacpp') runtime = 'llama.cpp';
        else if (runtime === 'llama.cpp' && /mlx/i.test([owner, ...models].join(' '))) runtime = 'mlx';
        return models.length ? { url: s.url, runtime, models } : undefined;
      } catch {
        return undefined;
      }
    }),
  );
  return found.filter((s): s is LocalServer => Boolean(s));
}

// ---- The test: the jobs Noctis would actually give a local model ----

type Check = (reply: { content: string; toolCalls: Array<{ name: string; args: any }> }) => boolean;
interface Probe { name: string; messages: Array<{ role: string; content: string }>; tools?: object[]; json?: boolean; check: Check }

const TOOLS = [
  { type: 'function', function: { name: 'read_file', description: 'Read a file in the repo', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } } },
  { type: 'function', function: { name: 'run_tests', description: 'Run the test suite', parameters: { type: 'object', properties: {} } } },
];

export const PROBES: Probe[] = [
  { name: 'call the right tool', tools: TOOLS, messages: [{ role: 'user', content: 'Open src/app.ts so we can look at it.' }], check: (r) => r.toolCalls.some((c) => c.name === 'read_file' && String(c.args?.path ?? '').includes('src/app.ts')) },
  { name: 'no tool when none is needed', tools: TOOLS, messages: [{ role: 'user', content: 'What does HTTP 404 mean? One sentence.' }], check: (r) => r.toolCalls.length === 0 && /not found/i.test(r.content) },
  { name: 'pick between tools', tools: TOOLS, messages: [{ role: 'user', content: 'Check whether the tests pass.' }], check: (r) => r.toolCalls.some((c) => c.name === 'run_tests') },
  {
    name: 'JSON extraction', json: true,
    messages: [{ role: 'system', content: 'Reply with JSON only: {"name": string, "count": number}.' }, { role: 'user', content: 'We shipped 14 builds of the Atlas app this week.' }],
    check: (r) => { try { const j = JSON.parse(r.content.replace(/```(?:json)?/g, '').trim()); return /atlas/i.test(j.name) && j.count === 14; } catch { return false; } },
  },
  {
    name: 'classify a task',
    messages: [{ role: 'system', content: 'Classify the task as exactly one word: review, debug, implement, mechanical, explain or plan.' }, { role: 'user', content: 'The login test fails with a null pointer since yesterday.' }],
    check: (r) => /^\W*debug\W*$/i.test(r.content.trim()),
  },
  {
    name: 'route or escalate',
    messages: [{ role: 'system', content: 'You route work. Answer "local" if a small model can do it reliably, "cloud" if it needs a strong agent. One word.' }, { role: 'user', content: 'Refactor the payment module across 30 files and keep all tests green.' }],
    check: (r) => /^\W*cloud\W*$/i.test(r.content.trim()),
  },
];

export interface ModelResult { url: string; runtime: LocalServer['runtime']; model: string; score: number; passed: string[]; failed: string[]; tokPerSec?: number; testedAt: string; error?: string }

async function ask(url: string, model: string, p: Probe, timeoutMs: number): Promise<{ content: string; toolCalls: Array<{ name: string; args: any }>; tokens: number; ms: number }> {
  const t0 = Date.now();
  const res = await fetch(`${url}/chat/completions`, {
    method: 'POST',
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, messages: p.messages, temperature: 0, max_tokens: 200, ...(p.tools ? { tools: p.tools } : {}), ...(p.json ? { response_format: { type: 'json_object' } } : {}) }),
  });
  if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 120)}`);
  const j = (await res.json()) as any;
  const m = j.choices?.[0]?.message ?? {};
  const toolCalls = (m.tool_calls ?? []).map((c: any) => {
    let args: any = {};
    try { args = typeof c.function?.arguments === 'string' ? JSON.parse(c.function.arguments) : c.function?.arguments ?? {}; } catch { /* bad JSON counts as wrong args */ }
    return { name: c.function?.name ?? '', args };
  });
  const content = String(m.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  return { content, toolCalls, tokens: j.usage?.completion_tokens ?? 0, ms: Date.now() - t0 };
}

/** Each probe twice (models are not deterministic even at temperature 0); a probe passes only if both tries do. */
export async function testModel(server: Pick<LocalServer, 'url' | 'runtime'>, model: string, opts: { rounds?: number; timeoutMs?: number } = {}): Promise<ModelResult> {
  const rounds = opts.rounds ?? 2;
  const passed: string[] = [];
  const failed: string[] = [];
  let tokens = 0;
  let ms = 0;
  try {
    for (const p of PROBES) {
      let ok = true;
      for (let i = 0; i < rounds; i++) {
        const r = await ask(server.url, model, p, opts.timeoutMs ?? 120_000);
        tokens += r.tokens;
        ms += r.ms;
        ok &&= p.check(r);
      }
      (ok ? passed : failed).push(p.name);
    }
  } catch (err) {
    return { url: server.url, runtime: server.runtime, model, score: 0, passed, failed: PROBES.map((p) => p.name).filter((n) => !passed.includes(n)), testedAt: new Date().toISOString(), error: (err as Error).message };
  }
  return { url: server.url, runtime: server.runtime, model, score: passed.length / PROBES.length, passed, failed, ...(tokens && ms ? { tokPerSec: Math.round((tokens / ms) * 1000) } : {}), testedAt: new Date().toISOString() };
}

// ---- Roles ----

export interface LocalRoles {
  /** Quick chat, routing and classifying: needs routing, classifying and the no-tool check. */
  fast?: { url: string; model: string; runtime?: LocalServer['runtime'] };
  /** Summaries and JSON extraction for logs and handoffs. */
  summarize?: { url: string; model: string; runtime?: LocalServer['runtime'] };
}

/** Best passing model per role; ties go to the faster one. Nothing is assigned that failed its role's checks. */
export function assignRoles(results: ModelResult[]): LocalRoles {
  const best = (need: string[]) =>
    results.filter((r) => !r.error && need.every((n) => r.passed.includes(n))).sort((a, b) => b.score - a.score || (b.tokPerSec ?? 0) - (a.tokPerSec ?? 0))[0];
  const fast = best(['classify a task', 'route or escalate', 'no tool when none is needed']);
  const summarize = best(['JSON extraction']);
  return {
    ...(fast ? { fast: { url: fast.url, model: fast.model, runtime: fast.runtime } } : {}),
    ...(summarize ? { summarize: { url: summarize.url, model: summarize.model, runtime: summarize.runtime } } : {}),
  };
}

export interface LocalState { hardware: Hardware; results: ModelResult[]; roles: LocalRoles; at: string }

export const localFile = () => join(kaizenHome(), 'local.json');

export async function loadLocal(): Promise<LocalState | undefined> {
  // Test runs never pick up the person's real local models.
  if (process.env.NODE_TEST_CONTEXT && !process.env.KAIZEN_HOME) return undefined;
  if (!existsSync(localFile())) return undefined;
  try {
    return JSON.parse(await readFile(localFile(), 'utf8')) as LocalState;
  } catch {
    return undefined;
  }
}

export async function saveLocal(s: LocalState): Promise<void> {
  await mkdir(dirname(localFile()), { recursive: true });
  await writeFile(localFile(), JSON.stringify(s, null, 2) + '\n');
}
