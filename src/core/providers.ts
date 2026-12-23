import type { Backend } from './chat.js';
import { modelExcluded } from './exclude.js';
import { countBrain } from './tokens.js';

/**
 * Model providers Kai can think with directly, over the OpenAI-compatible chat API. Calling the
 * provider directly (instead of through OpenCode) skips OpenCode's own agent prompt, so a planning
 * turn costs only Kai's prompt: far fewer tokens and about a second less per call.
 *
 * Every provider is named by environment variables only; keys are never stored by Noctis.
 *   openrouter  OPENROUTER_API_KEY                     free ":free" models, hundreds of open ones
 *   omniroute   OMNIROUTE_URL (default localhost:20128) one local endpoint over many free tiers, model "auto"
 *   qwen        QWEN_BASE_URL + QWEN_API_KEY (+ QWEN_MODEL)  any Qwen-serving OpenAI-compatible API
 *   ornith      ORNITH_BASE_URL (default local Ollama) + ORNITH_MODEL   MIT-licensed Ornith models, self-hosted
 *   xai         XAI_API_KEY (+ XAI_MODEL)              paid Grok via the Responses API
 *   ollama      OLLAMA_HOST (default 127.0.0.1:11434)  local models
 *   custom      ELLERY_LLM_URL + ELLERY_LLM_KEY + ELLERY_LLM_MODEL  any other OpenAI-compatible server
 */

export interface Provider {
  id: string;
  /** Base URL ending in /v1, or undefined when not configured. */
  url(env: NodeJS.ProcessEnv): string | undefined;
  keyEnv?: string;
  /** Model used when the spec names only the provider. */
  defaultModel(env: NodeJS.ProcessEnv): string | undefined;
  /** Free to use (free tier, self-hosted or local). */
  free: boolean;
  /** Who trained the models it usually serves, so the reviewer can come from a different one. */
  vendor: string;
}

const ollama = (env: NodeJS.ProcessEnv) => `${(env.OLLAMA_HOST || 'http://127.0.0.1:11434').replace(/\/$/, '')}/v1`;

export const PROVIDERS: Provider[] = [
  { id: 'qwen', url: (e) => e.QWEN_BASE_URL?.replace(/\/$/, ''), keyEnv: 'QWEN_API_KEY', defaultModel: (e) => e.QWEN_MODEL || 'qwen-plus', free: true, vendor: 'alibaba' },
  { id: 'ornith', url: (e) => (e.ORNITH_BASE_URL || ollama(e)).replace(/\/$/, ''), keyEnv: 'ORNITH_API_KEY', defaultModel: (e) => e.ORNITH_MODEL || 'ornith', free: true, vendor: 'ornith' },
  { id: 'omniroute', url: (e) => (e.OMNIROUTE_URL || 'http://localhost:20128/v1').replace(/\/$/, ''), keyEnv: 'OMNIROUTE_API_KEY', defaultModel: () => 'auto', free: true, vendor: 'mixed' },
  { id: 'openrouter', url: (e) => (e.OPENROUTER_API_KEY ? 'https://openrouter.ai/api/v1' : undefined), keyEnv: 'OPENROUTER_API_KEY', defaultModel: (e) => e.OPENROUTER_MODEL || 'qwen/qwen3-coder:free', free: true, vendor: 'mixed' },
  { id: 'xai', url: (e) => e.XAI_API_KEY?.trim() ? 'https://api.x.ai/v1' : undefined, keyEnv: 'XAI_API_KEY', defaultModel: (e) => e.XAI_MODEL?.trim() || 'grok-4.7', free: false, vendor: 'xai' },
  { id: 'ollama', url: ollama, defaultModel: (e) => e.OLLAMA_MODEL, free: true, vendor: 'local' },
  { id: 'custom', url: (e) => e.ELLERY_LLM_URL?.replace(/\/$/, ''), keyEnv: 'ELLERY_LLM_KEY', defaultModel: (e) => e.ELLERY_LLM_MODEL, free: false, vendor: 'custom' },
];

export function providerOf(id: string): Provider | undefined {
  return PROVIDERS.find((p) => p.id === id.toLowerCase());
}

export interface ResolvedModel {
  provider: Provider;
  url: string;
  model: string;
  apiKey?: string;
}

/**
 * "qwen", "qwen/qwen3.6-plus", "openrouter/qwen/qwen3-coder:free", "ornith/ornith-1.5-9b"…
 * Undefined when the first segment is not a direct provider, or the provider is not set up here.
 */
export function resolveModel(spec: string | undefined, env: NodeJS.ProcessEnv = process.env): ResolvedModel | undefined {
  if (!spec) return undefined;
  const [head, ...rest] = spec.trim().split('/');
  const provider = providerOf(head ?? '');
  if (!provider) return undefined;
  const url = provider.url(env);
  const model = rest.join('/') || provider.defaultModel(env);
  if (!url || !model) return undefined;
  const apiKey = provider.keyEnv ? env[provider.keyEnv] : undefined;
  // Hosted providers need their key; local ones (Ollama, a self-hosted Ornith, OmniRoute) do not.
  if (provider.id === 'qwen' && !apiKey) return undefined;
  return { provider, url, model, apiKey };
}

/**
 * Providers configured on this machine, best first for Kai's brain: the person's own Qwen key,
 * then a self-hosted Ornith, OmniRoute, OpenRouter's free models, a custom server. Local Ollama is
 * left to pickBackends, which tests it first. Excluded providers are skipped.
 */
export function configuredProviders(ex: Set<string>, env: NodeJS.ProcessEnv = process.env): ResolvedModel[] {
  const out: ResolvedModel[] = [];
  for (const p of PROVIDERS) {
    if (p.id === 'ollama' || ex.has(p.id)) continue;
    // Ornith and OmniRoute have local defaults; only count them when the person asked for them.
    if (p.id === 'ornith' && !env.ORNITH_BASE_URL && !env.ORNITH_MODEL) continue;
    if (p.id === 'omniroute' && !env.OMNIROUTE_URL && !env.OMNIROUTE_API_KEY) continue;
    const r = resolveModel(p.id, env);
    if (r && !modelExcluded(`${p.id}/${r.model}`, ex)) out.push(r);
  }
  return out;
}

/** A brain and, when there is one, a reviewer from another vendor (different models catch different mistakes). */
export function brainAndCritic(list: ResolvedModel[]): { brain?: ResolvedModel; critic?: ResolvedModel } {
  const brain = list[0];
  const critic = list.find((r) => r !== brain && (r.provider.vendor !== brain?.provider.vendor || r.provider.vendor === 'mixed'));
  return { brain, critic };
}

export type MakeBackend = (url: string, model: string, apiKey?: string) => Backend;

export function backendFor(r: ResolvedModel, make: MakeBackend): Backend {
  const backend = r.provider.id === 'xai' ? grokBackend(r) : make(r.url, r.model, r.apiKey);
  return { ...backend, id: `${r.provider.id}:${r.model}`, label: `${r.model} (${r.provider.id})` };
}

function grokBackend(r: ResolvedModel): Backend {
  return {
    id: `xai:${r.model}`,
    label: r.model,
    async ask(prompt, { system, signal, onDelta, onUsage }) {
      const res = await fetch(`${r.url}/responses`, {
        method: 'POST', signal, redirect: 'error',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${r.apiKey}` },
        body: JSON.stringify({
          model: r.model,
          store: false,
          input: [{ role: 'system', content: system }, { role: 'user', content: prompt }],
          max_output_tokens: Number(process.env.ELLERY_MAX_OUT) || 6000,
        }),
      });
      if (!res.ok) throw new Error(`Grok API answered ${res.status}`);
      const body = await res.json() as {
        status?: string;
        output?: Array<{ type: string; content?: Array<{ type: string; text?: string }> }>;
        usage?: { input_tokens?: number; output_tokens?: number; input_tokens_details?: { cached_tokens?: number } };
      };
      const text = (body.output ?? []).filter((item) => item.type === 'message')
        .flatMap((item) => item.content ?? []).filter((item) => item.type === 'output_text')
        .map((item) => item.text ?? '').join('').trim();
      onUsage?.(countBrain({
        prompt_tokens: body.usage?.input_tokens,
        completion_tokens: body.usage?.output_tokens,
        prompt_tokens_details: body.usage?.input_tokens_details,
      }, { in: system.length + prompt.length, out: text.length }));
      if (!text || body.status === 'failed' || body.status === 'incomplete') throw new Error('Grok returned no complete response');
      onDelta?.(text);
      return text;
    },
  };
}
