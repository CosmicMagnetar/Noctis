import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join, normalize, isAbsolute } from 'node:path';
import { lintSkill } from '../skills/store.js';
import { CLAUDE_MANIFEST, loadClaudePlugin } from './claude-plugin.js';

/**
 * A Noctis mod: written once, compiled into each harness's own plugin layout.
 *
 *   mods/<name>/kaizen-mod.json
 *   mods/<name>/skills/<skill>/SKILL.md     (agentskills.io folders)
 *   mods/<name>/commands/<command>.md       (slash-command prompts; $ARGUMENTS is the text after it)
 *   mods/<name>/...                         (scripts the hooks or MCP servers run)
 *
 * In hook and MCP commands, ${MOD_ROOT} is the mod's installed folder in that harness.
 */
export const MANIFEST = 'kaizen-mod.json';

export type HookEvent = 'before-tool' | 'after-tool' | 'session-start' | 'stop';
export const HOOK_EVENTS: HookEvent[] = ['before-tool', 'after-tool', 'session-start', 'stop'];

export interface ModHook {
  event: HookEvent;
  /** Shell command. Receives the harness's hook payload as JSON on stdin where the harness sends one. */
  command: string;
  /** Tool-name filter for before-tool/after-tool ("Bash", "Edit|Write"). Omit for every tool. */
  matcher?: string;
  timeoutSec?: number;
}

export interface ModCommand {
  name: string;
  description: string;
  /** Path of the prompt file inside the mod. */
  file: string;
  argumentHint?: string;
}

export interface ModMcp {
  command: string;
  args?: string[];
  env?: Record<string, string>;
}

export interface ModPanel {
  title: string;
  /** HTML file inside the mod that Noctis's app shows as a panel. */
  entry: string;
}

export interface ModManifest {
  name: string;
  version: string;
  description: string;
  author?: string;
  /** Skill folders inside the mod. Default: every skills/<name>/SKILL.md. */
  skills?: string[];
  /** Default: every commands/<name>.md, its description from frontmatter. */
  commands?: ModCommand[];
  hooks?: ModHook[];
  mcp?: Record<string, ModMcp>;
  panel?: ModPanel;
  /** Set for a Claude Code plugin: everything it runs in Claude Code, which is more than `hooks` and `mcp` hold. Never read from a file. */
  runs?: string[];
}

export interface Mod {
  dir: string;
  manifest: ModManifest;
  /** Resolved skill folders (relative to dir). */
  skills: string[];
  commands: ModCommand[];
  /** A plugin written for Claude Code: Claude gets the folder unchanged, and `gaps` is what the others cannot take. */
  claude?: { gaps: string[] };
}

const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Read and check a mod. Throws one error listing every problem. */
export async function loadMod(dir: string): Promise<Mod> {
  const file = join(dir, MANIFEST);
  if (!existsSync(file)) {
    if (existsSync(join(dir, CLAUDE_MANIFEST))) return loadClaudePlugin(dir);
    throw new Error(`${dir} has no ${MANIFEST} and is not a Claude Code plugin (${CLAUDE_MANIFEST})`);
  }
  let m: ModManifest;
  try {
    m = JSON.parse(await readFile(file, 'utf8')) as ModManifest;
  } catch (e) {
    throw new Error(`${MANIFEST} is not valid JSON: ${(e as Error).message}`);
  }
  const problems: string[] = [];
  if (!m || typeof m !== 'object') throw new Error(`${MANIFEST} must be an object`);
  delete m.runs;
  if (typeof m.name !== 'string' || !NAME.test(m.name) || m.name.length > 64) problems.push('name must be lowercase words joined by hyphens, at most 64 characters');
  if (typeof m.version !== 'string' || !/^\d+\.\d+\.\d+([-+][\w.-]+)?$/.test(m.version)) problems.push('version must be semver, e.g. 0.1.0');
  if (typeof m.description !== 'string' || !m.description.trim()) problems.push('description is required');

  const inside = (p: unknown, what: string): p is string => {
    if (typeof p !== 'string' || !p || isAbsolute(p) || normalize(p).startsWith('..')) {
      problems.push(`${what} must be a path inside the mod`);
      return false;
    }
    if (!existsSync(join(dir, p))) {
      problems.push(`${what} "${p}" does not exist`);
      return false;
    }
    return true;
  };

  // Skills: explicit list, or every skills/<name>/SKILL.md.
  let skills = m.skills ?? (existsSync(join(dir, 'skills')) ? (await readdir(join(dir, 'skills'))).sort().filter((n) => existsSync(join(dir, 'skills', n, 'SKILL.md'))).map((n) => `skills/${n}`) : []);
  skills = skills.filter((s) => inside(s, 'skill'));
  for (const s of skills) {
    const skillFile = join(dir, s, 'SKILL.md');
    if (!existsSync(skillFile)) {
      problems.push(`skill ${s} has no SKILL.md`);
      continue;
    }
    const lint = lintSkill(s.split('/').pop()!, await readFile(skillFile, 'utf8'));
    for (const p of lint.problems) problems.push(`skill ${s}: ${p}`);
  }

  // Commands: explicit list, or every commands/<name>.md.
  let commands: ModCommand[] = m.commands ?? [];
  if (!m.commands && existsSync(join(dir, 'commands'))) {
    for (const f of (await readdir(join(dir, 'commands'))).sort().filter((f) => f.endsWith('.md'))) {
      const fm = frontmatter(await readFile(join(dir, 'commands', f), 'utf8'));
      commands.push({ name: f.slice(0, -3), description: fm.description ?? '', file: `commands/${f}`, argumentHint: fm['argument-hint'] });
    }
  }
  commands = commands.filter((c) => {
    if (!c || typeof c.name !== 'string' || !NAME.test(c.name)) return problems.push(`command name "${c?.name}" must be lowercase words joined by hyphens`), false;
    if (!c.description) problems.push(`command ${c.name} needs a description`);
    return inside(c.file, `command ${c.name}`);
  });

  for (const h of m.hooks ?? []) {
    if (!HOOK_EVENTS.includes(h?.event)) problems.push(`hook event "${h?.event}" must be one of ${HOOK_EVENTS.join(', ')}`);
    if (typeof h?.command !== 'string' || !h.command.trim()) problems.push(`hook ${h?.event} needs a command`);
    if (h?.matcher && h.event !== 'before-tool' && h.event !== 'after-tool') problems.push(`hook ${h.event}: matcher only applies to before-tool and after-tool`);
  }
  for (const [name, s] of Object.entries(m.mcp ?? {})) {
    if (!/^[\w-]+$/.test(name)) problems.push(`MCP server name "${name}" may use letters, digits, _ and - only`);
    if (typeof s?.command !== 'string' || !s.command) problems.push(`MCP server ${name} needs a command`);
    if (s?.args && (!Array.isArray(s.args) || s.args.some((a) => typeof a !== 'string'))) problems.push(`MCP server ${name}: args must be strings`);
  }
  if (m.panel) {
    if (!m.panel.title) problems.push('panel needs a title');
    if (inside(m.panel.entry, 'panel entry') && !/\.html?$/.test(m.panel.entry)) problems.push('panel entry must be an .html file');
  }
  if (problems.length) throw new Error(`Mod ${m.name ?? dir} has problems:\n- ${problems.join('\n- ')}`);
  return { dir, manifest: m, skills, commands };
}

/** Everything the mod would run on someone's machine, one line each, for the install question. */
export function modRuns(m: ModManifest): string[] {
  if (m.runs) return m.runs;
  return [
    ...(m.hooks ?? []).map((h) => `${h.event}${h.matcher ? ` (${h.matcher})` : ''} hook: ${h.command}`),
    ...Object.entries(m.mcp ?? {}).map(([n, s]) => `MCP server "${n}": ${[s.command, ...(s.args ?? [])].join(' ')}${s.env && Object.keys(s.env).length ? ` (env: ${Object.keys(s.env).join(', ')})` : ''}`),
  ];
}

export function frontmatter(text: string): Record<string, string> {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  const out: Record<string, string> = {};
  if (!m) return out;
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z][\w-]*):\s*(.*)$/);
    if (kv) out[kv[1]!] = kv[2]!.replace(/^["']|["']$/g, '').trim();
  }
  return out;
}

/** The prompt body without its frontmatter. */
export function body(text: string): string {
  return text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
}
