import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * A sign-in that only looks present (a key in the environment, a config file) can still be dead: a
 * project with no billing, a revoked key, a retired model. A probe asks the provider once, without
 * spending tokens (list models, never generate), and the answer is cached for a day.
 */
export interface ProbeResult {
  ok: boolean;
  /** How long to trust this answer; a server that did not answer may be up a minute later. */
  ttlMs?: number;
  /** Plain words for doctor and the manager, never the credential. */
  detail: string;
}

export type Fetch = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{ status: number; ok: boolean; json(): Promise<unknown> }>;

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const cacheFile = () => join(process.env.KAIZEN_HOME || join(homedir(), '.kaizen'), 'probes.json');
/** The cache key says which key and model were probed without storing either. */
const fingerprint = (...parts: string[]) => createHash('sha256').update(['v2', ...parts].join('\0')).digest('hex').slice(0, 16);

async function cached(id: string, fp: string, run: () => Promise<ProbeResult>, maxAgeMs = DAY): Promise<ProbeResult> {
  let all: Record<string, { fp: string; at: number; result: ProbeResult }> = {};
  try {
    all = JSON.parse(await readFile(cacheFile(), 'utf8'));
  } catch {}
  const hit = all[id];
  if (hit && hit.fp === fp && Date.now() - hit.at < (hit.result.ttlMs ?? maxAgeMs)) return hit.result;
  const result = await run();
  all[id] = { fp, at: Date.now(), result };
  await mkdir(dirname(cacheFile()), { recursive: true }).catch(() => undefined);
  await writeFile(cacheFile(), JSON.stringify(all, null, 2), { mode: 0o600 }).catch(() => undefined);
  return result;
}

async function get(fetchFn: Fetch, url: string, headers: Record<string, string>): Promise<{ status: number; body?: unknown }> {
  const signal = AbortSignal.timeout(8000);
  const r = await fetchFn(url, { headers, signal });
  return { status: r.status, body: r.ok ? await r.json().catch(() => undefined) : undefined };
}

const modelIds = (body: unknown): string[] => {
  const b = body as { data?: { id?: string }[]; models?: { name?: string; id?: string }[] } | undefined;
  const list: { id?: string; name?: string }[] = [...(b?.data ?? []), ...(b?.models ?? [])];
  return list.map((m) => m.id ?? m.name ?? '').filter(Boolean);
};

/** Gemini with an API key: can this key list models at all? 400/401/403 is a dead or unbilled key. */
export async function probeGeminiKey(key: string, fetchFn: Fetch = fetch as Fetch): Promise<ProbeResult> {
  return cached('gemini', fingerprint(key), async () => {
    try {
      const r = await get(fetchFn, 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', { 'x-goog-api-key': key });
      if (r.status === 200) return { ok: true, detail: 'key works' };
      if ([400, 401, 403].includes(r.status)) return { ok: false, detail: `the Gemini API refused the key (HTTP ${r.status}): check that the API is enabled and the project has billing or free-tier access`, ttlMs: HOUR };
      return { ok: true, detail: `could not confirm the key (HTTP ${r.status})`, ttlMs: 600_000 };
    } catch {
      return { ok: true, detail: 'could not reach the Gemini API to check the key', ttlMs: 600_000 };
    }
  });
}

/**
 * An OpenAI-compatible endpoint (OpenRouter, Ollama, vLLM, …): does it answer, and is the configured
 * model still listed? A retired model (OpenRouter answers 410 when it is called) drops off the list.
 */
export async function probeOpenAiModel(baseUrl: string, model: string, key: string | undefined, fetchFn: Fetch = fetch as Fetch): Promise<ProbeResult> {
  return cached(`openai:${baseUrl}`, fingerprint(baseUrl, model, key ?? ''), async () => {
    try {
      const r = await get(fetchFn, `${baseUrl.replace(/\/+$/, '')}/models`, key ? { authorization: `Bearer ${key}` } : {});
      if (r.status === 401 || r.status === 403) return { ok: false, detail: `${host(baseUrl)} refused the key (HTTP ${r.status})`, ttlMs: HOUR };
      if (r.status !== 200) return { ok: true, detail: `could not list models at ${host(baseUrl)} (HTTP ${r.status})`, ttlMs: 600_000 };
      const ids = modelIds(r.body);
      if (ids.length && !ids.includes(model)) return { ok: false, detail: `${model} is no longer offered at ${host(baseUrl)} (retired or renamed): pick another model`, ttlMs: HOUR };
      return { ok: true, detail: `${model} is available` };
    } catch {
      return { ok: false, detail: `${host(baseUrl)} did not answer: is it running?`, ttlMs: 60_000 };
    }
  });
}

const host = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** Hermes keeps its model under `model:` in ~/.hermes/config.yaml: base_url, default, api_key. */
export function hermesModel(yaml: string): { baseUrl?: string; model?: string; key?: string } {
  const block = yaml.match(/^model:\s*\n((?:[ \t]+.*\n?)*)/m)?.[1] ?? '';
  const field = (k: string) => block.match(new RegExp(`^[ \\t]+${k}:\\s*["']?([^"'\\n#]+?)["']?\\s*$`, 'm'))?.[1];
  const baseUrl = field('base_url');
  const model = field('default') ?? field('model');
  const raw = field('api_key');
  const key = raw?.startsWith('${') || raw === 'ollama' ? undefined : raw;
  return { baseUrl, model, ...(key ? { key } : {}) };
}

export async function probeHermes(fetchFn: Fetch = fetch as Fetch, file = join(homedir(), '.hermes', 'config.yaml')): Promise<ProbeResult | undefined> {
  if (!existsSync(file)) return undefined;
  const m = hermesModel(await readFile(file, 'utf8'));
  const baseUrl = m.baseUrl ?? (process.env.OPENROUTER_API_KEY ? 'https://openrouter.ai/api/v1' : undefined);
  if (!baseUrl || !m.model) return undefined;
  return probeOpenAiModel(baseUrl, m.model, m.key ?? (/openrouter\.ai/.test(baseUrl) ? process.env.OPENROUTER_API_KEY : undefined), fetchFn);
}

/** Probes are network calls: off in tests unless a test asks for them, and off with KAIZEN_PROBE=off. */
export const probesOn = () => process.env.KAIZEN_PROBE !== 'off' && (!process.env.NODE_TEST_CONTEXT || process.env.KAIZEN_PROBE === 'on');
