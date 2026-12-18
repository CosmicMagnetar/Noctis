import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { kaizenHome } from './ledger.js';

/**
 * Switch harnesses and model providers off without uninstalling anything. Nothing is removed from
 * Ellery: an excluded agent is simply never routed to, and an excluded provider is never used as a
 * brain or a model. Used for open-model benchmarks ("no Claude, no Codex") and for people who want
 * Ellery on free models only.
 *
 * An entry is a harness id ("claude", "codex", "gemini"…), a provider ("anthropic", "openai",
 * "openrouter", "omniroute", "qwen", "ollama"…) or a preset:
 *   closed  = claude, codex, anthropic, openai, google, gemini   (closed-weight vendors)
 * Sources, all added together: ~/.kaizen/exclude.json, "exclude" in .kaizen/config.json and
 * ELLERY_EXCLUDE (comma-separated). "!name" in a later source turns an earlier exclusion back on.
 */

export const PRESETS: Record<string, string[]> = {
  closed: ['claude', 'codex', 'anthropic', 'openai', 'google', 'gemini', 'xai'],
};

/** Harness ids that imply a provider, and the other way round, so "claude" also stops Anthropic models. */
const SAME: Record<string, string[]> = {
  claude: ['anthropic'], anthropic: ['claude'],
  codex: ['openai'], openai: ['codex'],
  gemini: ['google'], google: ['gemini'],
  grok: ['xai'], xai: ['grok'],
};

/** Provider ids that are only a way in (an API), never a model maker. */
const ROUTE_ONLY = new Set(['qwen', 'ornith', 'omniroute', 'openrouter', 'ollama', 'custom', 'opencode']);

export const excludeFile = () => join(kaizenHome(), 'exclude.json');

function expand(list: string[]): string[] {
  return list.flatMap((x) => PRESETS[x] ?? [x]).flatMap((x) => [x, ...(SAME[x] ?? [])]);
}

function apply(set: Set<string>, entries: unknown): void {
  if (!Array.isArray(entries)) return;
  for (const raw of entries) {
    const e = String(raw).trim().toLowerCase();
    if (!e) continue;
    if (e.startsWith('!')) for (const x of expand([e.slice(1)])) set.delete(x);
    else for (const x of expand([e])) set.add(x);
  }
}

function readJson(file: string): any {
  try {
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined;
  } catch {
    return undefined;
  }
}

/** Every excluded harness and provider, lower-case. Synchronous so routing code can call it anywhere. */
export function exclusions(repo?: string, env: NodeJS.ProcessEnv = process.env): Set<string> {
  const set = new Set<string>();
  apply(set, readJson(excludeFile()));
  if (repo) apply(set, readJson(join(repo, '.kaizen', 'config.json'))?.exclude);
  apply(set, (env.ELLERY_EXCLUDE ?? '').split(','));
  return set;
}

/** The person's own list (~/.kaizen/exclude.json), as they wrote it. */
export function savedExclusions(): string[] {
  const j = readJson(excludeFile());
  return Array.isArray(j) ? j.map(String) : [];
}

export async function saveExclusions(list: string[]): Promise<string[]> {
  const clean = [...new Set(list.map((x) => x.trim().toLowerCase()).filter(Boolean))];
  await mkdir(kaizenHome(), { recursive: true });
  await writeFile(excludeFile(), JSON.stringify(clean, null, 2) + '\n');
  return clean;
}

/**
 * Is this model off? Models are named "provider/model" (OpenCode, OpenRouter: "openrouter/anthropic/…").
 * Every path segment but the last is checked, so excluding "anthropic" also stops "openrouter/anthropic/claude-x".
 */
export function modelExcluded(model: string | undefined, ex: Set<string>): boolean {
  if (!model || !ex.size) return false;
  const parts = model.toLowerCase().split('/');
  const name = parts.at(-1)!;
  // gpt-oss is OpenAI's open-weight model: excluding the closed vendor leaves it on.
  const openWeight = /^gpt-oss/.test(name);
  // The first segment is the provider; later ones name the model's maker, so excluding the "qwen" provider
  // (a Qwen API) does not stop "openrouter/qwen/…", while excluding "anthropic" stops "openrouter/anthropic/…".
  const hit = (p: string, i: number) => ex.has(p) && !(openWeight && p === 'openai') && (i === 0 || !ROUTE_ONLY.has(p));
  if (parts.slice(0, -1).some(hit)) return true;
  // Bare model names from closed vendors, in case no provider prefix was given.
  if (ex.has('anthropic') && /^claude/.test(name)) return true;
  if (ex.has('openai') && /^(gpt-(?!oss)|o\d|codex)/.test(name)) return true;
  if (ex.has('google') && /^gemini/.test(name)) return true;
  if (ex.has('xai') && /^grok(?:-|$)/.test(name)) return true;
  return false;
}

/** One line for status bars and doctor: what is switched off. */
export function describeExclusions(ex: Set<string>): string {
  return ex.size ? `off: ${[...ex].sort().join(', ')}` : 'nothing switched off';
}
