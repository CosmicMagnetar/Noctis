import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { mkdir, readdir, readFile, symlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';
import { lintSkill, portabilityNote, scanSkill } from './store.js';

/**
 * Every skill on this machine, and which agents can see it.
 *   ~/.claude/skills   Claude Code
 *   ~/.agents/skills   Codex, OpenCode, Cursor and the other agents that read the open skills folder
 * Sharing a skill links its folder into the side that lacks it, so both read the same files.
 */
export type Side = 'claude' | 'agents';

export interface CatalogSkill {
  name: string;
  description: string;
  /** Which folders hold it (as a real folder or a link). */
  in: Record<Side, boolean>;
  problems: string[];
  /** "Claude Code only: model, hooks": keys other agents ignore. */
  note?: string;
}

export const sideDirs = (home = homedir()): Record<Side, string> => ({ claude: join(home, '.claude', 'skills'), agents: join(home, '.agents', 'skills') });

const present = (p: string) => existsSync(p) || isLink(p);
function isLink(p: string): boolean {
  try { return lstatSync(p).isSymbolicLink(); } catch { return false; }
}

async function names(dir: string): Promise<string[]> {
  if (!existsSync(dir)) return [];
  return (await readdir(dir)).filter((n) => !n.startsWith('.') && existsSync(join(dir, n, 'SKILL.md')));
}

export async function catalog(home = homedir()): Promise<CatalogSkill[]> {
  const dirs = sideDirs(home);
  const all = new Set([...(await names(dirs.claude)), ...(await names(dirs.agents))]);
  const out: CatalogSkill[] = [];
  for (const name of [...all].sort()) {
    const where = { claude: existsSync(join(dirs.claude, name, 'SKILL.md')), agents: existsSync(join(dirs.agents, name, 'SKILL.md')) };
    const file = join(where.claude ? dirs.claude : dirs.agents, name, 'SKILL.md');
    const info = lintSkill(name, await readFile(file, 'utf8').catch(() => ''));
    const note = portabilityNote(info.extraKeys);
    out.push({ name, description: info.description, in: where, problems: info.problems, ...(note ? { note } : {}) });
  }
  return out;
}

export interface ShareResult { name: string; status: 'linked' | 'already' | 'risky' | 'missing' | 'blocked'; to?: Side; findings?: string[] }

/**
 * Link one skill into the side that lacks it. A skill the safety scan flags is not linked unless
 * `force`: the person reads it first. A real folder of the same name on the other side is never touched.
 */
export async function shareSkill(name: string, opts: { home?: string; force?: boolean } = {}): Promise<ShareResult> {
  if (!/^[A-Za-z0-9][\w.-]*$/.test(name)) return { name, status: 'missing' };
  const dirs = sideDirs(opts.home);
  const has = { claude: existsSync(join(dirs.claude, name, 'SKILL.md')), agents: existsSync(join(dirs.agents, name, 'SKILL.md')) };
  if (!has.claude && !has.agents) return { name, status: 'missing' };
  if (has.claude && has.agents) return { name, status: 'already' };
  const from: Side = has.claude ? 'claude' : 'agents';
  const to: Side = from === 'claude' ? 'agents' : 'claude';
  const link = join(dirs[to], name);
  if (present(link)) return { name, status: 'blocked', to };
  const src = realpathSync(join(dirs[from], name));
  const findings = await scanSkill(src);
  if (findings.length && !opts.force) return { name, status: 'risky', to, findings };
  await mkdir(dirs[to], { recursive: true });
  // Both ends resolved, so the relative link holds when a parent folder is itself a link (/var on a Mac).
  await symlink(relative(realpathSync(dirs[to]), src), link, 'dir');
  return { name, status: 'linked', to };
}

/** Share every skill one side lacks; risky ones are left for the person to read. */
export async function shareAll(home = homedir()): Promise<ShareResult[]> {
  const out: ShareResult[] = [];
  for (const s of await catalog(home)) if (!s.in.claude || !s.in.agents) out.push(await shareSkill(s.name, { home }));
  return out;
}
