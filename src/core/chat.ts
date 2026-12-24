import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { capture, streamLines, which } from './exec.js';
import { cleanArgs, planEnv } from './claude-login.js';
import { exclusions, modelExcluded } from './exclude.js';
import { backendFor, brainAndCritic, configuredProviders, resolveModel } from './providers.js';
import { loadLocal } from './local.js';
import type { ApproveProviderSwitch, ProviderTarget } from './provider-switch.js';
import { detectLimit, providerUnavailable } from './limits.js';
import { classify } from './router.js';
import { withVoice } from './voice.js';
import type { HarnessId, TaskKind, Usage } from './types.js';

/**
 * Three lanes, picked per message:
 *   fast  – greetings, small talk, quick questions: smallest model, no tools, no repo copy, streamed.
 *   think – "think harder", decisions, trade-offs: two models argue, a manager model decides.
 *   task  – real coding work: the full isolated, verified run (core/run.ts).
 */
export type Lane = 'fast' | 'think' | 'task';

export interface Intent {
  lane: Lane;
  prompt: string;
  kind?: TaskKind;
  /** think lane: 1 = one round of argument, 2 = argument plus rebuttal. */
  depth?: 1 | 2;
}

const GREETING = /^(hi+|hey+|hello+|yo|sup|hola|namaste|thanks?|thank you|ty|ok(ay)?|cool|nice|good (morning|afternoon|evening|night)|gm|gn|bye|how are you|who are you|what can you do)\b[\s!.?]*$/i;
const THINK = /\b(think (even )?(harder|deeper|deeply|carefully|it through)|really think|deliberate|debate|argue|pros and cons|trade-?offs?|should (we|i)|which (is|one is) better|compare|decide|strategy|weigh)\b/i;
const ACTION = /\b(fix|add|implement|build|create|write|refactor|rename|remove|delete|update|upgrade|migrate|change|make|test|debug|review|plan|explain|document|optimi[sz]e|port|move|install|set ?up)\b/i;
const CODEY = /[`{}();=<>]|\.(ts|js|py|go|rs|md|json|tsx|jsx|css|html)\b|\/[\w-]+\//;

export function classifyIntent(text: string, mode: 'auto' | 'fast' | 'think' | 'chat' | 'work' = 'auto'): Intent {
  let prompt = text.trim();
  let forced: Lane | undefined;
  let depth: 1 | 2 = 1;
  const slash = prompt.match(/^\/(think|deep|fast|chat|work|run|task)\b\s*/i);
  if (slash) {
    const c = slash[1]!.toLowerCase();
    forced = c === 'think' ? 'think' : c === 'deep' ? 'think' : c === 'run' || c === 'task' || c === 'work' ? 'task' : 'fast';
    if (c === 'deep') depth = 2;
    prompt = prompt.slice(slash[0].length).trim();
  }
  if (/\b(think (even )?harder|really think|go deep|in depth)\b/i.test(prompt)) depth = 2;
  if (forced === 'task') return { lane: 'task', prompt, kind: classify(prompt) };
  if (forced) return { lane: forced, prompt, depth };
  if (mode === 'chat') return { lane: 'fast', prompt };
  if (mode === 'work') return { lane: 'task', prompt, kind: classify(prompt) };

  const words = prompt.split(/\s+/).filter(Boolean).length;
  if (GREETING.test(prompt)) return { lane: mode === 'think' ? 'think' : 'fast', prompt, depth };
  if (mode === 'think' || THINK.test(prompt)) {
    // "Should we refactor X" is a decision to deliberate; "refactor X" is work.
    if (!ACTION.test(prompt) || THINK.test(prompt)) return { lane: 'think', prompt, depth };
  }
  if (mode === 'fast' && !ACTION.test(prompt)) return { lane: 'fast', prompt };
  const question = /\?\s*$/.test(prompt) || /^(what|why|how|who|when|where|is|are|can|could|would|do|does|tell me)\b/i.test(prompt);
  if (ACTION.test(prompt) || CODEY.test(prompt)) return { lane: 'task', prompt, kind: classify(prompt) };
  if (question || words <= 8) return { lane: 'fast', prompt };
  return { lane: 'task', prompt, kind: classify(prompt) };
}

// ---------- events ----------

export type ChatEvent =
  | { type: 'lane'; lane: Lane; model: string; depth?: number }
  | { type: 'delta'; text: string }
  | { type: 'voice'; role: 'advocate' | 'critic' | 'manager'; model: string; text: string; round: number }
  | { type: 'status' | 'provider-status'; text: string }
  | { type: 'final'; text: string; model: string; ms: number }
  | { type: 'error'; text: string };

export interface Turn {
  role: 'user' | 'kai';
  text: string;
  /** Kai asked the person questions in this turn; their next message answers them. */
  ask?: boolean;
  /** Kai proposed a plan in this turn and is waiting for Start or changes. */
  proposal?: boolean;
}

// ---------- model backends ----------

export interface Backend {
  id: string;
  label: string;
  /**
   * Stream a reply. Returns the full text. `light`: a bounded check with everything it needs in the prompt,
   * so Claude thinks less and leaves out the person's hooks and the project's notes.
   */
  ask(prompt: string, opts: { system: string; onDelta?: (t: string) => void; signal?: AbortSignal; tier: 'fast' | 'strong' | 'top'; cwd?: string; light?: boolean; onUsage?: (u: Usage) => void }): Promise<string>;
}

/** Read on every call so a changed OLLAMA_HOST takes effect without restarting. */
export const ollamaHost = () => process.env.OLLAMA_HOST?.replace(/\/$/, '') || 'http://127.0.0.1:11434';
/** Small local models that answer chat quickly, best first. Any installed one wins. */
export const FAST_LOCAL = ['qwen3.5:4b', 'qwen3.6:4b', 'qwen3:4b', 'gemma4:4b', 'gemma3:4b', 'llama3.2:3b', 'phi4-mini', 'qwen3.5:9b', 'qwen3:8b', 'llama3.1:8b'];

export async function ollamaModel(preferred?: string, localHost?: string): Promise<string | undefined> {
  try {
    const r = await fetch(`${localHost ?? ollamaHost()}/api/tags`, { signal: AbortSignal.timeout(800), ...(localHost ? { redirect: 'error' } : {}) });
    if (!r.ok) return undefined;
    const models = ((await r.json()) as { models?: Array<{ name: string; remote_host?: string; remote_model?: string }> }).models ?? [];
    const names = models.filter((m) => !localHost || (!m.remote_host && !m.remote_model && !/[:/-]cloud(?:$|[:/-])/i.test(m.name))).map((m) => m.name);
    const hit = preferred ? names.find((n) => n === preferred || n === `${preferred}:latest`) : undefined;
    if (hit) return hit;
    return FAST_LOCAL.find((m) => names.includes(m) || names.includes(`${m}:latest`));
  } catch {
    return undefined;
  }
}

/**
 * Context window to ask Ollama for. Its default is 4K tokens on GPUs under 24 GiB, and longer prompts
 * are cut silently, which drops the manager's rules or the person's message. Sizes come in a few fixed
 * steps (at least 16K) because every change of num_ctx makes Ollama reload the model.
 * KAIZEN_OLLAMA_CTX caps it for machines with little memory.
 */
export function ollamaContext(promptChars: number, cap = Number(process.env.KAIZEN_OLLAMA_CTX) || 65_536): number {
  const need = Math.ceil(promptChars / 3) + 4_096; // about 3 characters a token, plus room for the reply
  const step = [16_384, 32_768, 65_536, 131_072].find((s) => s >= need) ?? 131_072;
  return Math.max(2_048, Math.min(step, cap));
}

export function ollamaBackend(model: string, on?: { name: string; url: string; token: string }, localHost?: string): Backend {
  return {
    id: `ollama:${model}${on ? `@${on.name}` : ''}`,
    label: `${model} (${on ? `on ${on.name}` : 'local'})`,
    async ask(prompt, { system, onDelta, signal, onUsage }) {
      const r = await fetch(on ? `${on.url}/api/node/llm/chat` : `${localHost ?? ollamaHost()}/api/chat`, {
        method: 'POST',
        ...(localHost ? { redirect: 'error' } : {}),
        ...(on ? { headers: { authorization: `Bearer ${on.token}`, 'content-type': 'application/json' } } : {}),
        signal,
        body: JSON.stringify({
          model, stream: true, think: false,
          options: { num_ctx: ollamaContext(system.length + prompt.length) },
          messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }],
        }),
      });
      if (!r.ok || !r.body) throw new Error(`Ollama answered ${r.status}`);
      let text = '';
      let buf = '';
      for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
        buf += Buffer.from(chunk).toString('utf8');
        let i: number;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 1);
          if (!line.trim()) continue;
          const j = JSON.parse(line) as { message?: { content?: string }; prompt_eval_count?: number; eval_count?: number };
          if (j.eval_count !== undefined) onUsage?.({ inputTokens: j.prompt_eval_count ?? 0, outputTokens: j.eval_count, costUsd: 0 });
          const d = j.message?.content ?? '';
          if (d) {
            text += d;
            onDelta?.(d);
          }
        }
      }
      return text.trim();
    },
  };
}

/** Pull streamed text out of one line of `claude -p --output-format stream-json --include-partial-messages`. */
export function claudeDelta(line: string): { delta?: string; final?: string; error?: string; usage?: Usage } {
  let m: any;
  try {
    m = JSON.parse(line);
  } catch {
    return {};
  }
  if (m.type === 'stream_event' && m.event?.type === 'content_block_delta' && m.event.delta?.type === 'text_delta') return { delta: m.event.delta.text };
  if (m.type === 'result') {
    const u = m.usage;
    const usage = u && { inputTokens: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), cachedTokens: u.cache_read_input_tokens ?? 0, outputTokens: u.output_tokens ?? 0, ...(typeof m.total_cost_usd === 'number' ? { costUsd: m.total_cost_usd } : {}) };
    return { ...(m.is_error ? { error: String(m.result ?? m.subtype ?? 'error') } : { final: typeof m.result === 'string' ? m.result : undefined }), ...(usage ? { usage } : {}) };
  }
  return {};
}

const CLAUDE_TIER = { fast: { model: 'haiku', effort: 'low' }, strong: { model: 'sonnet', effort: 'medium' }, top: { model: 'opus', effort: 'high' } } as const;

/** Does this project's own Claude settings hold a sign-in (Bedrock, Vertex, a key helper)? Then Claude only works when started here. */
export function signsInHere(dir: string): boolean {
  return ['settings.json', 'settings.local.json'].some((name) => {
    try {
      const s = JSON.parse(readFileSync(join(dir, '.claude', name), 'utf8')) as Record<string, unknown> | null;
      return Boolean(s && (s.apiKeyHelper || s.awsAuthRefresh || s.awsCredentialExport || Object.keys(s.env ?? {}).some((k) => /^(ANTHROPIC_|CLAUDE_CODE_|AWS_|GOOGLE_|CLOUD_ML_)/.test(k))));
    } catch {
      return false; // no such file, or not readable
    }
  });
}

/** Claude Code as a plain chat model: no tools, a short system prompt, nothing saved. Much faster than a full session. */
export function claudeBackend(bin: string, flags: Set<string>, tier: 'fast' | 'strong' | 'top'): Backend {
  const t = CLAUDE_TIER[tier];
  return {
    id: `claude:${t.model}`,
    label: `Claude ${t.model[0]!.toUpperCase()}${t.model.slice(1)}`,
    async ask(prompt, { system, onDelta, signal, cwd, light, onUsage }) {
      const args = ['-p', prompt, '--output-format', 'stream-json', '--verbose', '--model', t.model];
      if (flags.has('--include-partial-messages')) args.push('--include-partial-messages');
      if (flags.has('--system-prompt')) args.push('--system-prompt', system);
      if (flags.has('--tools')) args.push('--tools', '');
      if (flags.has('--effort')) args.push('--effort', light ? 'low' : t.effort);
      // Only the hooks: the rest of the settings may hold how the person signs in.
      if (light && flags.has('--settings')) args.push('--settings', '{"disableAllHooks":true}');
      if (flags.has('--no-session-persistence')) args.push('--no-session-persistence');
      if (flags.has('--disable-slash-commands')) args.push('--disable-slash-commands');
      const clean = cleanArgs(flags);
      if (clean.length) args.push(...clean);
      else if (flags.has('--strict-mcp-config')) args.push('--strict-mcp-config');
      let text = '';
      let final: string | undefined;
      let error: string | undefined;
      const code = await streamLines(bin, args, {
        cwd: light && !signsInHere(cwd ?? process.cwd()) ? tmpdir() : cwd ?? process.cwd(),
        env: await planEnv(bin),
        signal,
        onLine: (line) => {
          const d = claudeDelta(line);
          if (d.delta) {
            text += d.delta;
            onDelta?.(d.delta);
          }
          if (d.final !== undefined) final = d.final;
          if (d.error) error = d.error;
          if (d.usage) onUsage?.(d.usage);
        },
      });
      if (error) throw new Error(error.split('\n')[0]);
      if (code !== 0 && !text && !final) throw new Error(`Claude Code exited ${code}`);
      if (!text && final) onDelta?.(final);
      return (final ?? text).trim();
    },
  };
}

/** Codex as a chat model (non-streaming JSONL; we emit the final message). Used as the second voice in debates. */
export function codexBackend(bin: string): Backend {
  return {
    id: 'codex',
    label: 'Codex',
    async ask(prompt, { system, onDelta, signal, cwd, onUsage }) {
      let text = '';
      await streamLines(bin, ['exec', '--json', '--sandbox', 'read-only', '--skip-git-repo-check', `${system}\n\n${prompt}`], {
        cwd: cwd ?? process.cwd(),
        signal,
        onLine: (line) => {
          try {
            const m = JSON.parse(line) as { type?: string; item?: { type?: string; text?: string }; usage?: { input_tokens?: number; cached_input_tokens?: number; output_tokens?: number } };
            // Codex gives tokens but no price.
            if (m.type === 'turn.completed' && m.usage) onUsage?.({ inputTokens: m.usage.input_tokens ?? 0, cachedTokens: m.usage.cached_input_tokens ?? 0, outputTokens: m.usage.output_tokens ?? 0 });
            if (m.type === 'item.completed' && /message/.test(m.item?.type ?? '') && m.item?.text) text = m.item.text;
          } catch {
            // not JSON
          }
        },
      });
      if (!text) throw new Error('Codex returned nothing');
      onDelta?.(text);
      return text.trim();
    },
  };
}

/**
 * OpenCode as the manager's brain: any model OpenCode can reach (its free models, OpenRouter, a local server),
 * so planning and review spend no Claude or ChatGPT plan. Runs OpenCode's read-only plan agent in the
 * current folder: it can look at the repo, never edit it. The answer is the last text the model wrote.
 */
export function opencodeBackend(bin: string, model: string): Backend {
  return {
    id: `opencode:${model}`,
    label: `${model} (OpenCode)`,
    async ask(prompt, { system, onDelta, signal, cwd, onUsage }) {
      let last = '';
      let error: string | undefined;
      const code = await streamLines(bin, ['run', '--model', model, '--agent', 'plan', '--archived', '--format', 'json', `${system}\n\n${prompt}`], {
        cwd: cwd ?? process.cwd(),
        signal,
        onLine: (line) => {
          try {
            const m = JSON.parse(line) as { type?: string; part?: { text?: string; cost?: number; tokens?: { input?: number; output?: number; reasoning?: number; cache?: { read?: number } } }; error?: { message?: string } };
            const used = m.part?.tokens; // reported per step
            if (used) onUsage?.({ inputTokens: used.input ?? 0, cachedTokens: used.cache?.read ?? 0, outputTokens: (used.output ?? 0) + (used.reasoning ?? 0), ...(typeof m.part?.cost === 'number' ? { costUsd: m.part.cost } : {}) });
            if (m.type === 'text' && m.part?.text?.trim()) {
              last = m.part.text;
              onDelta?.(m.part.text);
            }
            if (m.type === 'error') error = m.error?.message ?? 'OpenCode reported an error';
          } catch {
            // not JSON
          }
        },
      });
      if (error) throw new Error(error);
      if (!last) throw new Error(`OpenCode returned nothing (exit ${code})`);
      return last.trim();
    },
  };
}

/**
 * A brain that thinks in this repo's folder. CLI brains (Claude Code, Codex, OpenCode) load the
 * folder's own notes and memory, so a server started in another folder must not leak that folder's
 * facts into this repo's plans.
 */
export function inFolder(b: Backend, cwd: string | undefined): Backend {
  if (!cwd) return b;
  return { get id() { return b.id; }, get label() { return b.label; }, ask: (prompt, opts) => b.ask(prompt, { ...opts, cwd: opts.cwd ?? cwd }) };
}

/** The same brain, with every call's usage also given to `charge`: how a plan counts planning and reviews. */
export function metered(b: Backend, charge: (u: Usage) => void): Backend {
  return { get id() { return b.id; }, get label() { return b.label; }, ask: (prompt, opts) => b.ask(prompt, { ...opts, onUsage: (u) => { charge(u); opts.onUsage?.(u); } }) };
}

/** `ELLERY_BRAIN=<provider/model>` puts every lane (chat, planning, review) on OpenCode with that model. */
export const opencodeBrainModel = () => process.env.ELLERY_BRAIN?.trim() || undefined;

let claudeFlags: Promise<Set<string>> | undefined;
async function flagsOf(bin: string): Promise<Set<string>> {
  claudeFlags ??= capture(bin, ['--help'], { timeoutMs: 8000 }).then((r) => new Set(r.stdout.match(/--[a-z][a-z-]+/g) ?? []));
  return claudeFlags;
}

export interface Backends {
  additional?: Backend[];
  localBrain?: true;
  local?: Backend;
  fast?: Backend;
  strong?: Backend;
  top?: Backend;
  /** A second vendor for the critic, when available: different models catch different mistakes. */
  other?: Backend;
}

export async function pickBackends(prefer?: { fastLocal?: string; harness?: HarnessId }): Promise<Backends> {
  const ex = exclusions(process.cwd());
  const brainModel = opencodeBrainModel();
  if (process.env.ELLERY_LOCAL_BRAIN === '1') {
    let host: URL;
    try { host = new URL(ollamaHost()); } catch { return { localBrain: true }; }
    if (!['http:', 'https:'].includes(host.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(host.hostname) || ex.has('ollama')) return { localBrain: true };
    const endpoint = host.origin;
    const model = await ollamaModel(prefer?.fastLocal ?? process.env.OLLAMA_MODEL, endpoint);
    const local = model ? ollamaBackend(model, undefined, endpoint) : undefined;
    return { localBrain: true, fast: local, strong: local, top: local };
  }
  const [claude, codex, local] = await Promise.all([ex.has('claude') ? undefined : which('claude'), ex.has('codex') ? undefined : which('codex'), ollamaModel(prefer?.fastLocal)]);
  const b: Backends = {};
  const { openAiBackend } = await import('./manager.js');
  const open = configuredProviders(ex);
  b.additional = open.map((provider) => backendFor(provider, openAiBackend));
  if (brainModel && !modelExcluded(brainModel, ex)) {
    // A direct provider ("qwen/…", "openrouter/…", "ornith/…") is called straight, without OpenCode's agent prompt.
    const direct = resolveModel(brainModel);
    const oc = direct ? undefined : await which('opencode');
    const o = direct ? backendFor(direct, openAiBackend) : oc ? opencodeBackend(oc, brainModel) : undefined;
    if (o) {
      const critic = open.find((r) => r.provider.id !== direct?.provider.id);
      return { fast: o, strong: o, top: o, additional: b.additional, other: critic ? backendFor(critic, openAiBackend) : undefined };
    }
  }
  const flags = claude ? await flagsOf(claude) : new Set<string>();
  if (claude) {
    b.fast = claudeBackend(claude, flags, 'fast');
    b.strong = claudeBackend(claude, flags, 'strong');
    b.top = claudeBackend(claude, flags, 'top');
  }
  if (codex) {
    const cx = codexBackend(codex);
    b.other = cx;
    b.strong ??= cx;
    b.top ??= cx;
    if (prefer?.harness === 'codex') b.strong = b.top = cx;
  }
  // No Claude or Codex (not installed, or switched off): the open providers set up here think instead.
  const { brain, critic } = brainAndCritic(open);
  if (brain) {
    const ob = backendFor(brain, openAiBackend);
    b.strong ??= ob;
    b.top ??= ob;
  }
  if (critic && !b.other) b.other = backendFor(critic, openAiBackend);
  // A model `noctis local test` passed for quick work wins over guessing by name, whatever server runs it.
  const tested = prefer?.fastLocal ? undefined : (await loadLocal())?.roles.fast;
  const testedUp = tested && (await fetch(`${tested.url}/models`, { signal: AbortSignal.timeout(600) }).then((r) => r.ok).catch(() => false));
  if (tested && testedUp) {
    // Ollama's own API is used for Ollama models: its OpenAI endpoint cannot set the context size.
    const l = tested.runtime === 'ollama' ? ollamaBackend(tested.model) : { ...openAiBackend(tested.url, tested.model), label: `${tested.model} (local)` };
    b.fast = b.local = l;
    b.strong ??= l;
    b.top ??= l;
  } else if (local) {
    const l = ollamaBackend(local);
    b.fast = b.local = l; // a local small model answers "hello" before a cloud call would even connect
    b.strong ??= l;
    b.top ??= l;
  }
  // No local model here, but a linked machine has one: its GPU answers the quick turns.
  if (!local && !(tested && testedUp) && !prefer?.fastLocal) {
    const { nodeChatModel } = await import('../node/client.js');
    const far = await nodeChatModel(FAST_LOCAL).catch(() => undefined);
    if (far) {
      const l = ollamaBackend(far.model, far.node);
      b.fast = l;
      b.strong ??= l;
      b.top ??= l;
    }
  }
  // The built-in agent's models chat and manage when nothing else is here to do it.
  const { nativeDef, OPENROUTER } = await import('../agents/registry.js');
  const n = await nativeDef();
  const key = n && process.env[n.apiKeyEnv ?? 'OPENROUTER_API_KEY'];
  if (n && key) {
    const { openAiBackend } = await import('./manager.js');
    const at = (model: string) => openAiBackend(n.endpoint ?? OPENROUTER, model, key, n.freeOnly ? { body: { provider: { max_price: { prompt: 0, completion: 0 } } } } : {});
    b.fast ??= at(n.models.light);
    b.strong ??= at(n.models.medium);
    b.top ??= at(n.models.hard);
    if (!b.other && b.strong.id !== `openai:${n.models.hard}`) b.other = at(n.models.hard);
  }
  b.fast ??= b.strong;
  return b;
}

// ---------- lanes ----------

const KAI_SYSTEM = `You are Kai, the assistant inside Noctis, a tool that runs coding agents (Claude Code, Codex, OpenCode) on the user's repositories and verifies their work.
Voice: warm, casual and brief, like a sharp friend. No preamble, no flattery, no recaps. If something they said is wrong or there is a better way, say so kindly in one line. If they want changes made, say you can run it: they just describe what they want built.`;

function withHistory(prompt: string, history: Turn[]): string {
  const recent = history.slice(-6);
  if (!recent.length) return prompt;
  return `Conversation so far:\n${recent.map((t) => `${t.role === 'user' ? 'User' : 'Kai'}: ${t.text.slice(0, 800)}`).join('\n')}\n\nUser: ${prompt}`;
}

export async function fastReply(prompt: string, history: Turn[], b: Backends, emit: (e: ChatEvent) => void, signal?: AbortSignal, voice = false, approveSwitch?: ApproveProviderSwitch): Promise<string> {
  const candidates = [b.fast, b.strong, b.top, b.other, ...(b.additional ?? []), b.local].filter((m): m is Backend => Boolean(m));
  const ready = [...new Map(candidates.map((m) => [m.id, m])).values()];
  const t0 = Date.now();
  let failed: ProviderTarget | undefined;
  for (const m of ready) {
    if (failed && approveSwitch && !(await approveSwitch({ from: failed, to: m, signal }))) continue;
    if (signal?.aborted) throw signal.reason;
    let streamed = false;
    try {
      const text = await m.ask(withVoice(withHistory(prompt, history), voice), {
        system: KAI_SYSTEM, tier: 'fast', signal, onDelta: (d) => {
          if (!streamed) emit({ type: 'lane', lane: 'fast', model: m.label });
          streamed = true;
          emit({ type: 'delta', text: d });
        },
      });
      if (!text.trim()) { failed = m; continue; }
      if (!streamed) emit({ type: 'lane', lane: 'fast', model: m.label });
      emit({ type: 'final', text, model: m.label, ms: Date.now() - t0 });
      return text;
    } catch (err) {
      if (signal?.aborted || streamed) throw err;
      const message = (err as Error).message;
      if (!providerUnavailable(message) && !detectLimit(message) && !/\b(?:40[123]|429|50[234])\b|returned no|exited/i.test(message)) throw err;
      failed = m;
    }
  }
  throw new Error(b.localBrain ? 'Start Ollama with a local model, then try again.' : 'Connect a chat model in Settings, then try again.');
}

const ADVOCATE = `${KAI_SYSTEM}
You are the ADVOCATE in a short internal debate. Give your best concrete answer or recommendation to the question, with the 2-3 strongest reasons. Under 150 words.`;
const CRITIC = `${KAI_SYSTEM}
You are the CRITIC in a short internal debate. Another model will answer the same question. Argue for the strongest alternative, and name the risks, hidden costs and failure cases a careful manager would worry about. Be specific. Under 150 words.`;
const REBUT = `${KAI_SYSTEM}
You are continuing an internal debate. Read the other side's argument, concede what is right, and push back where it is wrong. Under 120 words.`;
const MANAGER = `${KAI_SYSTEM}
You are the MANAGER. Two advisers argued below. Weigh them like an experienced engineering manager: what matters most, what is reversible, what it costs.
Then give the user the decision and the reasoning in plain language: start with the answer in one or two sentences, then the key reasons, then what would change your mind. Under 250 words. Do not mention "advocate" or "critic".`;

/**
 * Manager mode: an advocate and a critic answer in parallel (different vendors when possible),
 * optionally rebut each other, then the strongest model decides.
 */
export async function deliberate(prompt: string, history: Turn[], b: Backends, depth: 1 | 2, emit: (e: ChatEvent) => void, signal?: AbortSignal, voice = false): Promise<string> {
  const advocate = b.strong ?? b.fast;
  const critic = b.other && b.other !== advocate ? b.other : b.strong ?? b.fast;
  const manager = b.top ?? b.strong ?? b.fast;
  if (!advocate || !critic || !manager) throw new Error('No model found for thinking mode. Install Claude Code or Codex.');
  const t0 = Date.now();
  emit({ type: 'lane', lane: 'think', model: manager.label, depth });
  const q = withHistory(prompt, history);
  emit({ type: 'status', text: `${advocate.label} and ${critic.label} are arguing it out…` });
  const [a1, c1] = await Promise.all([
    advocate.ask(q, { system: ADVOCATE, tier: 'strong', signal }),
    critic.ask(q, { system: CRITIC, tier: 'strong', signal }),
  ]);
  emit({ type: 'voice', role: 'advocate', model: advocate.label, text: a1, round: 1 });
  emit({ type: 'voice', role: 'critic', model: critic.label, text: c1, round: 1 });
  let transcript = `ADVISER A (${advocate.label}):\n${a1}\n\nADVISER B (${critic.label}):\n${c1}`;
  if (depth === 2) {
    emit({ type: 'status', text: 'Second round: each side answers the other…' });
    const [a2, c2] = await Promise.all([
      advocate.ask(`Question: ${q}\n\nThe other side argued:\n${c1}`, { system: REBUT, tier: 'strong', signal }),
      critic.ask(`Question: ${q}\n\nThe other side argued:\n${a1}`, { system: REBUT, tier: 'strong', signal }),
    ]);
    emit({ type: 'voice', role: 'advocate', model: advocate.label, text: a2, round: 2 });
    emit({ type: 'voice', role: 'critic', model: critic.label, text: c2, round: 2 });
    transcript += `\n\nA, REBUTTAL:\n${a2}\n\nB, REBUTTAL:\n${c2}`;
  }
  emit({ type: 'status', text: `${manager.label} is deciding…` });
  const text = await manager.ask(withVoice(`Question: ${q}\n\n${transcript}`, voice), { system: MANAGER, tier: 'top', signal, onDelta: (d) => emit({ type: 'delta', text: d }) });
  emit({ type: 'voice', role: 'manager', model: manager.label, text, round: depth + 1 });
  emit({ type: 'final', text, model: manager.label, ms: Date.now() - t0 });
  return text;
}
