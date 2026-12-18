import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { extraAgent } from '../agents/registry.js';
import { profileLine, type AgentProfiles } from './profiles.js';
import type { BuiltinHarness, HarnessId } from './types.js';

/**
 * What each installed harness is good at, plus the skills, plugins and MCP servers the
 * person has set up for it. The manager reads a compact summary of this so it can give each
 * subtask to the harness that fits and tell that harness which of its own skills to use.
 * Only names are read: never config values, which may hold keys.
 */
export interface Capability {
  id: HarnessId;
  strengths: string;
  skills: string[];
  plugins: string[];
  mcp: string[];
}

/** Defaults from what each tool is built for; the person can override them in .kaizen/config.json. */
export const STRENGTHS: Record<BuiltinHarness, string> = {
  claude: 'deep reasoning, planning, multi-file features, hard debugging, large refactors (Opus/Sonnet)',
  codex: 'precise edits, tests, a second-vendor review that catches different bugs, terminal work',
  opencode: 'cheap or free models for mechanical and bulk work: renames, docs, formatting, boilerplate',
  hermes: 'research and web lookups, long-running tool use, memory across sessions, messaging and automations',
  gemini: 'very long context reading',
};

const MAX_NAMES = 30;

/** Every folder holding a SKILL.md, up to `depth` levels down (Hermes groups skills by category). */
export async function skillNames(root: string, depth = 3): Promise<string[]> {
  if (!existsSync(root)) return [];
  const found: string[] = [];
  const walk = async (dir: string, left: number): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    if (entries.some((e) => e.isFile() && e.name === 'SKILL.md')) {
      found.push(dir.split('/').pop()!);
      return;
    }
    if (left <= 0) return;
    await Promise.all(entries.filter((e) => (e.isDirectory() || e.isSymbolicLink()) && !e.name.startsWith('.')).map((e) => walk(join(dir, e.name), left - 1)));
  };
  await walk(root, depth);
  return [...new Set(found)].sort();
}

async function text(file: string): Promise<string> {
  try {
    return await readFile(file, 'utf8');
  } catch {
    return '';
  }
}

/** Keys of a top-level JSON object field, tolerating // comments (jsonc). */
export function jsonKeys(raw: string, field: string): string[] {
  if (!raw) return [];
  try {
    const obj = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, '')) as Record<string, unknown>;
    const v = obj[field];
    return v && typeof v === 'object' ? Object.keys(v) : [];
  } catch {
    return [];
  }
}

/** `[mcp_servers.<name>]` tables in a Codex config.toml. */
export function tomlMcpNames(raw: string): string[] {
  return [...new Set([...raw.matchAll(/^\[mcp_servers\.([\w-]+)\]/gm)].map((m) => m[1]!))];
}

/** Two-space keys directly under `mcp_servers:` in a Hermes config.yaml. */
export function yamlMcpNames(raw: string): string[] {
  const block = raw.match(/^mcp_servers:\s*\n((?:[ \t]+.*\n?|\s*\n)*)/m)?.[1] ?? '';
  return [...block.matchAll(/^ {2}([\w-]+):/gm)].map((m) => m[1]!);
}

export async function scanCapabilities(available: Iterable<HarnessId>, repo?: string, home = homedir()): Promise<Capability[]> {
  const ids = [...available];
  return Promise.all(
    ids.map(async (id): Promise<Capability> => {
      const cap: Capability = { id, strengths: extraAgent(id)?.strengths ?? STRENGTHS[id as BuiltinHarness] ?? 'a coding agent', skills: [], plugins: [], mcp: [] };
      const projectSkills = repo ? [join(repo, '.agents', 'skills'), join(repo, '.claude', 'skills')] : [];
      if (id === 'claude') {
        cap.skills = (await Promise.all([join(home, '.claude', 'skills'), ...projectSkills].map((d) => skillNames(d, 1)))).flat();
        cap.plugins = jsonKeys(await text(join(home, '.claude', 'plugins', 'installed_plugins.json')), 'plugins').map((p) => p.split('@')[0]!);
        cap.mcp = jsonKeys(await text(join(home, '.claude.json')), 'mcpServers');
      } else if (id === 'codex') {
        cap.skills = (await Promise.all([join(home, '.codex', 'skills'), join(home, '.agents', 'skills'), ...projectSkills].map((d) => skillNames(d, 2)))).flat();
        cap.mcp = tomlMcpNames(await text(join(home, '.codex', 'config.toml')));
      } else if (id === 'opencode') {
        const dir = join(home, '.config', 'opencode');
        cap.skills = (await Promise.all([join(dir, 'skill'), join(dir, 'skills'), join(home, '.claude', 'skills'), ...projectSkills].map((d) => skillNames(d, 1)))).flat();
        cap.mcp = [...jsonKeys(await text(join(dir, 'opencode.json')), 'mcp'), ...jsonKeys(await text(join(dir, 'opencode.jsonc')), 'mcp')];
      } else if (id === 'hermes') {
        cap.skills = await skillNames(join(home, '.hermes', 'skills'), 3);
        cap.mcp = yamlMcpNames(await text(join(home, '.hermes', 'config.yaml')));
      }
      cap.skills = [...new Set(cap.skills)];
      return cap;
    }),
  );
}

/** The compact block the manager sees: one line of strengths and capped name lists per harness. */
export function summarizeCapabilities(caps: Capability[]): string {
  const list = (label: string, xs: string[]) => (xs.length ? ` ${label}: ${xs.slice(0, MAX_NAMES).join(', ')}${xs.length > MAX_NAMES ? ` (+${xs.length - MAX_NAMES})` : ''}.` : '');
  return caps.map((c) => `- ${c.id}: ${c.strengths}.${list('skills', c.skills)}${list('plugins', c.plugins)}${list('mcp', c.mcp)}`).join('\n');
}

/** Each agent's profile (strengths, what it is good at, shell, skills and mods) becomes its line for the manager. */
export function applyProfiles(caps: Capability[], profiles: AgentProfiles): Capability[] {
  return caps.filter((c) => profiles[c.id]?.enabled !== false).map((c) => (profiles[c.id] ? { ...c, strengths: profileLine(c.id, { strengths: c.strengths, ...profiles[c.id] }) } : c));
}

/** The person's own words about a harness beat the defaults. */
export function applyStrengths(caps: Capability[], overrides?: Partial<Record<string, string>>): Capability[] {
  return caps.map((c) => (overrides?.[c.id] ? { ...c, strengths: overrides[c.id]! } : c));
}
