import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { KaizenConfig } from './config.js';
import { kaizenHome } from './ledger.js';
import type { HarnessId, TaskKind } from './types.js';

/**
 * Agent profiles: what each agent is good at and how much it may do, in one file people can read and
 * edit (~/.kaizen/profiles.json), with per-repo overrides under "agentProfiles" in .kaizen/config.json.
 * (Custom agent definitions live elsewhere: "agents" in ~/.kaizen/agents.json and config.)
 * Noctis ships researched defaults (docs: reports/Adaptive agent harness design.md); anything the
 * person writes wins, field by field.
 */

/**
 * - sandboxed: any command, but inside the run's checkout, with no network unless `network` is true.
 * - allowlist: only read-only git, the verify command and `allow` entries.
 * - open: any command, no sandbox. Only for machines that are themselves disposable.
 */
export type ShellPolicy = 'sandboxed' | 'allowlist' | 'open';

/** Work tags the manager plans with: the task kinds plus "ui", "browse" and "research". */
export type WorkTag = TaskKind | Specialty;

/** Kinds of work that cut across task kinds, and that some agents are much better at than others. */
export type Specialty = 'ui' | 'browse' | 'research' | 'automation' | 'long-context' | 'writing' | 'data';

export interface AgentProfile {
  /** One line for the manager. */
  strengths?: string;
  /** What to send this agent first. Order among agents that share a tag follows the file's order. */
  goodAt?: WorkTag[];
  /** False hides the agent from planning and routing. */
  enabled?: boolean;
  shell?: ShellPolicy;
  /** Sandboxed shell may reach the whole network. Without it, only package registries and `domains`. */
  network?: boolean;
  /** Extra hosts a sandboxed shell may reach (package registries are always allowed). */
  domains?: string[];
  /** Extra commands for the allowlist policy, as prefixes ("npm run lint"). */
  allow?: string[];
  /** Skills this agent should use whenever they fit (names of its installed skills). */
  skills?: string[];
  /** Mods: plugin folders or .zip files loaded for every run (Claude Code: --plugin-dir). */
  mods?: string[];
  /** Model names for heavy and light work, when the agent takes one. */
  model?: { default?: string; light?: string };
}

export type AgentProfiles = Record<string, AgentProfile>;

/** Researched defaults, November 2026. See the report for sources and caveats. */
export const DEFAULT_PROFILES: AgentProfiles = {
  claude: {
    strengths: 'multi-file features, UI and frontend design (leads WebDev Arena and Design Arena), planning, hard debugging, refactors; richest plugins, hooks and skills',
    goodAt: ['ui', 'implement', 'debug', 'plan', 'writing'],
    shell: 'sandboxed',
  },
  codex: {
    strengths: 'precise edits, tests and terminal work, a second-vendor review that catches different bugs, web research (top BrowseComp; headless runs get web search, not the desktop browser), single-file HTML pages',
    goodAt: ['review', 'research', 'browse', 'debug', 'data'],
    shell: 'sandboxed',
  },
  opencode: {
    strengths: 'cheap or free models for mechanical and bulk work: renames, docs, formatting, boilerplate',
    goodAt: ['mechanical'],
    shell: 'sandboxed',
  },
  hermes: {
    strengths: 'research and web lookups, long-running tool use, memory across sessions, messaging and automations',
    goodAt: ['research', 'automation'],
    shell: 'sandboxed',
  },
  gemini: { strengths: 'very long context reading', goodAt: ['long-context', 'explain'], shell: 'sandboxed' },
};

export function profilesFile(): string {
  return join(kaizenHome(), 'profiles.json');
}

export async function readProfilesFile(): Promise<AgentProfiles> {
  const file = profilesFile();
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(await readFile(file, 'utf8')) as AgentProfiles;
  } catch (err) {
    throw new Error(`${file} is not valid JSON: ${(err as Error).message}`);
  }
}

/** Defaults, then ~/.kaizen/profiles.json, then the repo's "agentProfiles", merged per field. Legacy "strengths" still works. */
export async function loadProfiles(config?: Pick<KaizenConfig, 'agentProfiles' | 'strengths'>): Promise<AgentProfiles> {
  return mergeProfiles(DEFAULT_PROFILES, await readProfilesFile(), config?.agentProfiles ?? {}, Object.fromEntries(Object.entries(config?.strengths ?? {}).filter(([, v]) => v).map(([k, v]) => [k, { strengths: v }])));
}

export function mergeProfiles(...layers: AgentProfiles[]): AgentProfiles {
  const out: AgentProfiles = {};
  for (const layer of layers) {
    for (const [id, p] of Object.entries(layer ?? {})) {
      if (!p || typeof p !== 'object') continue;
      const prev = out[id] ?? {};
      out[id] = { ...prev, ...p, ...(p.model || prev.model ? { model: { ...prev.model, ...p.model } } : {}) };
    }
  }
  return out;
}

/** Validate and write the person's file (the app's settings page saves through this). */
export async function saveProfilesFile(p: AgentProfiles): Promise<void> {
  const clean: AgentProfiles = {};
  for (const [id, x] of Object.entries(p)) {
    if (!/^[a-z0-9][a-z0-9_-]{0,40}$/.test(id) || !x || typeof x !== 'object') throw new Error(`Bad agent id: ${id}`);
    if (x.shell && !['sandboxed', 'allowlist', 'open'].includes(x.shell)) throw new Error(`${id}: shell must be sandboxed, allowlist or open`);
    for (const k of ['goodAt', 'allow', 'skills', 'mods'] as const) {
      if (x[k] !== undefined && (!Array.isArray(x[k]) || !(x[k] as unknown[]).every((s) => typeof s === 'string'))) throw new Error(`${id}: ${k} must be a list of text`);
    }
    clean[id] = x;
  }
  await mkdir(dirname(profilesFile()), { recursive: true });
  await writeFile(profilesFile(), JSON.stringify(clean, null, 2) + '\n');
}

export function shellOf(p: AgentProfile | undefined): ShellPolicy {
  return p?.shell ?? 'sandboxed';
}

/** Order agents for a task: those good at it first (in profile order), then the rest as given. Disabled ones drop. */
export function rankFor(tag: WorkTag, agents: HarnessId[], profiles: AgentProfiles): HarnessId[] {
  const live = agents.filter((a) => profiles[a]?.enabled !== false);
  const order = Object.keys(profiles);
  const good = live.filter((a) => profiles[a]?.goodAt?.includes(tag)).sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return [...good, ...live.filter((a) => !good.includes(a))];
}

/** "- claude: … (good at: ui, implement; shell: sandboxed)" lines for the manager. */
export function profileLine(id: string, p: AgentProfile): string {
  const bits = [p.goodAt?.length ? `good at: ${p.goodAt.join(', ')}` : '', `shell: ${shellOf(p)}`, p.skills?.length ? `use skills: ${p.skills.join(', ')}` : '', p.mods?.length ? `mods loaded: ${p.mods.length}` : ''].filter(Boolean);
  return `${p.strengths ?? ''} (${bits.join('; ')})`;
}
