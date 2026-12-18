import { execFile } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { scanCapabilities } from '../core/capabilities.js';
import { kaizenHome } from '../core/ledger.js';
import type { HarnessId } from '../core/types.js';
import { hashDir, lintSkill, parseFrontmatter, scanSkill } from './store.js';

/**
 * The gap filler. Before a plan part runs, Ellery checks that its agent has the skills (and MCP
 * servers) the manager said the part needs. A missing skill is found, scanned, pinned by hash and
 * copied into that agent's own skills folder. It installs on its own only when the skill comes from
 * this machine (another harness, the Ellery store) or from a vetted source; anything else is a
 * question for the person. Risky skills are never installed this way.
 *
 *   ~/.kaizen/skills-vetted.json   {"sources":["github.com/anthropics/skills"],"hashes":{"name":"<sha256>"}}
 *   ~/.kaizen/skills-sources.json  {"git":["https://github.com/anthropics/skills"],"registry":"https://skills.sh"}
 *   ~/.kaizen/skills-pins.json     what Ellery installed where, with the hash it installed
 */

const run = promisify(execFile);

/** Past about this many skills an agent picks the wrong one more often (doctor warns at the same line). */
export const SKILL_CEILING = 20;

export type GapStatus = 'present' | 'installed' | 'declined' | 'refused' | 'missing' | 'unsupported';

export interface GapResult {
  agent: HarnessId;
  /** The skill name, or `mcp:<server>` for an MCP server. */
  need: string;
  status: GapStatus;
  note: string;
  source?: string;
  sha256?: string;
  dir?: string;
}

export interface Candidate {
  name: string;
  /** Where it came from, for the person: a path, `git:<url>` or `skills.sh:<owner/repo>`. */
  source: string;
  local: boolean;
  dir: string;
  /** A temp folder to remove afterwards. */
  cleanup?: string;
}

export interface SkillSources {
  git?: string[];
  /** A skills.sh-compatible registry: GET /api/search?q=, GET /api/download/<owner>/<repo>/<skill>. Off unless set. */
  registry?: string;
}

export interface Vetted {
  sources?: string[];
  hashes?: Record<string, string>;
}

export interface GapOptions {
  /** Home folder that holds the harness folders (~/.claude, ~/.codex …). Tests pass a temp one. */
  home?: string;
  repo?: string;
  /** Ask the person; resolves undefined when no one answers. Without it unvetted skills are declined. */
  ask?: (question: string) => Promise<string | undefined>;
  /** Why the skill is needed, shown in the question. */
  why?: string;
  sources?: SkillSources;
  vetted?: Vetted;
  fetch?: typeof fetch;
}

/** The folder a harness reads its own skills from, where Ellery installs a missing one. */
export function skillTarget(agent: HarnessId, home = homedir()): string | undefined {
  switch (agent) {
    case 'claude': return join(home, '.claude', 'skills');
    case 'codex': return join(home, '.codex', 'skills');
    case 'opencode': return join(home, '.config', 'opencode', 'skills');
    case 'hermes': return join(home, '.hermes', 'skills');
    default: return undefined;
  }
}

/** Every folder on this machine a skill might already be in, the target agent's own first-excluded. */
export function localSkillRoots(agent: HarnessId, home = homedir(), repo?: string): string[] {
  const roots = [
    ...(repo ? [join(repo, '.agents', 'skills'), join(repo, '.claude', 'skills')] : []),
    join(home, '.kaizen', 'skills'),
    join(home, '.claude', 'skills'),
    join(home, '.agents', 'skills'),
    join(home, '.codex', 'skills'),
    join(home, '.config', 'opencode', 'skills'),
    join(home, '.config', 'opencode', 'skill'),
    join(home, '.hermes', 'skills'),
  ];
  const own = skillTarget(agent, home);
  return [...new Set(roots)].filter((r) => r !== own);
}

/** The folder named `name` holding a SKILL.md, up to `depth` levels under root (Hermes nests by category). */
export async function findSkillDir(root: string, name: string, depth = 3): Promise<string | undefined> {
  if (!existsSync(root)) return undefined;
  const direct = join(root, name);
  if (existsSync(join(direct, 'SKILL.md'))) return direct;
  if (depth <= 0) return undefined;
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return undefined;
  }
  for (const e of entries) {
    if (e.name.startsWith('.') || !(e.isDirectory() || e.isSymbolicLink())) continue;
    const hit = await findSkillDir(join(root, e.name), name, depth - 1);
    if (hit) return hit;
  }
  return undefined;
}

const safeName = (name: string) => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) && name.length <= 64;

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

export const vettedFile = () => join(kaizenHome(), 'skills-vetted.json');
export const sourcesFile = () => join(kaizenHome(), 'skills-sources.json');
export const pinsFile = () => join(kaizenHome(), 'skills-pins.json');

export const loadVetted = () => readJson<Vetted>(vettedFile(), {});
export const loadSources = () => readJson<SkillSources>(sourcesFile(), {});

/** `https://github.com/a/b.git` and `git:github.com/a/b` both become `github.com/a/b`. */
export function normSource(s: string): string {
  return s.replace(/^(git|skills\.sh):/, '').replace(/^[a-z+]+:\/\//, '').replace(/^git@([^:]+):/, '$1/').replace(/\.git$/, '').replace(/\/+$/, '').toLowerCase();
}

export function isVetted(c: Pick<Candidate, 'name' | 'source'>, sha256: string, vetted: Vetted): boolean {
  if (vetted.hashes?.[c.name] && vetted.hashes[c.name] === sha256) return true;
  const src = normSource(c.source);
  // skills.sh sources are GitHub repos.
  const alt = c.source.startsWith('skills.sh:') ? `github.com/${src}` : src;
  return (vetted.sources ?? []).map(normSource).some((v) => v && [src, alt].some((x) => x === v || x.startsWith(v + '/')));
}

/** A skill already on this machine, in another harness's folder or a Ellery store. */
export async function findLocal(name: string, agent: HarnessId, home = homedir(), repo?: string): Promise<Candidate | undefined> {
  for (const root of localSkillRoots(agent, home, repo)) {
    const dir = await findSkillDir(root, name);
    if (dir) return { name, source: dir, local: true, dir: await realpath(dir) };
  }
  return undefined;
}

/** A shallow clone of each configured git source, looking for the skill inside. */
export async function findInGit(name: string, urls: string[]): Promise<Candidate | undefined> {
  for (const url of urls) {
    const tmp = await mkdtemp(join(tmpdir(), 'kz-skill-git-'));
    try {
      await run('git', ['clone', '--quiet', '--depth', '1', '--', url, join(tmp, 'repo')], { timeout: 60_000 });
      const dir = await findSkillDir(join(tmp, 'repo'), name, 3);
      if (dir) return { name, source: `git:${url}`, local: false, dir, cleanup: tmp };
    } catch {
      // unreachable or not a repository: try the next source
    }
    await rm(tmp, { recursive: true, force: true });
  }
  return undefined;
}

/** skills.sh's own search and download endpoints (what its CLI uses). The best-installed exact match wins. */
export async function findInRegistry(name: string, base: string, f: typeof fetch = fetch): Promise<Candidate | undefined> {
  const root = base.replace(/\/$/, '');
  try {
    const res = await f(`${root}/api/search?q=${encodeURIComponent(name)}`, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return undefined;
    const j = (await res.json()) as { skills?: Array<{ skillId?: string; name?: string; source?: string; installs?: number }> };
    const hit = (j.skills ?? []).filter((s) => (s.skillId ?? s.name) === name && typeof s.source === 'string' && /^[\w.-]+\/[\w.-]+$/.test(s.source)).sort((a, b) => (b.installs ?? 0) - (a.installs ?? 0))[0];
    if (!hit) return undefined;
    const dl = await f(`${root}/api/download/${hit.source}/${encodeURIComponent(name)}`, { signal: AbortSignal.timeout(30_000) });
    if (!dl.ok) return undefined;
    const body = (await dl.json()) as { files?: Array<{ path?: string; contents?: string }> };
    if (!body.files?.length) return undefined;
    const tmp = await mkdtemp(join(tmpdir(), 'kz-skill-reg-'));
    const dir = join(tmp, name);
    for (const file of body.files) {
      if (typeof file.path !== 'string' || typeof file.contents !== 'string') continue;
      const dest = resolve(dir, file.path);
      if (!dest.startsWith(dir + sep)) continue; // no writing outside the skill folder
      await mkdir(dirname(dest), { recursive: true });
      await writeFile(dest, file.contents);
    }
    if (!existsSync(join(dir, 'SKILL.md'))) return void (await rm(tmp, { recursive: true, force: true }));
    return { name, source: `skills.sh:${hit.source}`, local: false, dir, cleanup: tmp };
  } catch {
    return undefined;
  }
}

const SCRIPT = /\.(sh|bash|zsh|py|js|mjs|cjs|ts|rb|pl|ps1)$/;

/** What the person sees before saying yes: size, and everything in it that can run. */
export async function describeSkill(dir: string): Promise<{ files: number; bytes: number; runs: string[] }> {
  const files = await walk(dir);
  let bytes = 0;
  const runs: string[] = [];
  for (const f of files) {
    const st = await stat(f);
    bytes += st.size;
    const rel = relative(dir, f);
    if (SCRIPT.test(f) || (st.mode & 0o111) !== 0) runs.push(rel);
  }
  const text = await readFile(join(dir, 'SKILL.md'), 'utf8').catch(() => '');
  const tools = parseFrontmatter(text)?.['allowed-tools'];
  if (tools) runs.push(`allowed-tools: ${tools}`);
  const shells = [...text.matchAll(/```(?:bash|sh|shell|zsh)\n([\s\S]*?)```/g)].flatMap((m) => m[1]!.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')));
  for (const cmd of [...new Set(shells)].slice(0, 5)) runs.push(`$ ${cmd.slice(0, 100)}`);
  return { files: files.length, bytes, runs };
}

const size = (n: number) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`);

export function gapQuestion(agent: HarnessId, c: Candidate, d: { files: number; bytes: number; runs: string[] }, why?: string, count?: number): string {
  return [
    `${agent} needs the skill "${c.name}"${why ? ` for "${why}"` : ''}. Install it into ${agent}'s skills?`,
    `  from: ${c.source} (not on your vetted list)`,
    `  size: ${d.files} file${d.files === 1 ? '' : 's'}, ${size(d.bytes)}`,
    `  can run: ${d.runs.length ? d.runs.join('; ') : 'nothing (instructions only)'}`,
    ...(count !== undefined && count >= SKILL_CEILING ? [`  ${agent} already has ${count} skills; past about ${SKILL_CEILING} it picks the wrong one more often. Consider removing ones you do not use.`] : []),
    'a) Install it',
    'b) Skip: run the part without it',
  ].join('\n');
}

/** The terminal's ask path for `kaizen skills need`: no terminal, no answer. */
export async function askLine(question: string): Promise<string | undefined> {
  if (!process.stdin.isTTY) return undefined;
  const { createInterface } = await import('node:readline/promises');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(`${question}\n> `);
  } finally {
    rl.close();
  }
}

/** "a", "1", "yes", "install" … mean install; anything else, or no answer, means skip. */
export const saidYes = (answer?: string) => Boolean(answer && /^\s*(a\b|1\b|y(es)?\b|install|ok\b|sure)/i.test(answer));

interface Pin {
  sha256: string;
  source: string;
  dir: string;
  installedAt: string;
}

async function pin(agent: HarnessId, name: string, entry: Pin): Promise<void> {
  const pins = await readJson<Record<string, Pin>>(pinsFile(), {});
  pins[`${agent}:${name}`] = entry;
  await mkdir(dirname(pinsFile()), { recursive: true });
  await writeFile(pinsFile(), JSON.stringify(pins, null, 2) + '\n');
}

/** Skills Ellery installed whose bytes changed since (by an agent or an update), or that were removed. */
export async function checkPins(): Promise<string[]> {
  const pins = await readJson<Record<string, Pin>>(pinsFile(), {});
  const changed: string[] = [];
  for (const [key, p] of Object.entries(pins)) if (!existsSync(p.dir) || (await hashDir(p.dir)) !== p.sha256) changed.push(key);
  return changed;
}

/**
 * Make sure `agent` has `need` before a part runs. `need` is a skill name or `mcp:<server>`.
 * MCP servers are only reported: copying another harness's MCP config could carry its keys.
 */
export async function fillGap(agent: HarnessId, need: string, opts: GapOptions = {}): Promise<GapResult> {
  const home = opts.home ?? homedir();
  const [cap] = await scanCapabilities([agent], opts.repo, home);
  if (need.startsWith('mcp:')) {
    const server = need.slice(4);
    if (cap?.mcp.includes(server)) return { agent, need, status: 'present', note: `${agent} has MCP server ${server}` };
    const others = (await scanCapabilities((['claude', 'codex', 'opencode', 'hermes'] as HarnessId[]).filter((h) => h !== agent), opts.repo, home)).filter((c) => c.mcp.includes(server)).map((c) => c.id);
    return { agent, need, status: 'missing', note: `${agent} has no MCP server "${server}"${others.length ? ` (${others.join(', ')} has it)` : ''}; add it to ${agent}'s config yourself: Ellery does not copy MCP config, which may hold keys` };
  }
  if (!safeName(need)) return { agent, need, status: 'refused', note: `"${need}" is not a valid skill name` };
  if (cap?.skills.includes(need)) return { agent, need, status: 'present', note: `${agent} has ${need}` };
  const target = skillTarget(agent, home);
  if (!target) return { agent, need, status: 'unsupported', note: `Ellery does not know where ${agent} reads skills from` };

  const sources = opts.sources ?? (await loadSources());
  const c = (await findLocal(need, agent, home, opts.repo)) ?? (sources.git?.length ? await findInGit(need, sources.git) : undefined) ?? (sources.registry ? await findInRegistry(need, sources.registry, opts.fetch) : undefined);
  if (!c) return { agent, need, status: 'missing', note: `no skill "${need}" on this machine${sources.git?.length || sources.registry ? ' or in your skill sources' : `; add sources in ${sourcesFile()}`}` };
  try {
    const text = await readFile(join(c.dir, 'SKILL.md'), 'utf8');
    const lint = lintSkill(need, text);
    if (lint.problems.length) return { agent, need, status: 'refused', source: c.source, note: `${need} from ${c.source} is not a valid skill: ${lint.problems.join('; ')}` };
    const risky = await scanSkill(c.dir);
    if (risky.length) return { agent, need, status: 'refused', source: c.source, note: `${need} from ${c.source} was not installed: the scan found risky content (${risky.join('; ')}). Read it, then add it yourself with kaizen skills add --force if you trust it` };
    const sha256 = await hashDir(c.dir);
    const count = (await readdir(target).catch(() => [])).filter((n) => existsSync(join(target, n, 'SKILL.md'))).length;
    if (!c.local && !isVetted(c, sha256, opts.vetted ?? (await loadVetted()))) {
      const q = gapQuestion(agent, c, await describeSkill(c.dir), opts.why, count);
      const answer = opts.ask ? await opts.ask(q) : undefined;
      if (!saidYes(answer)) return { agent, need, status: 'declined', source: c.source, sha256, note: answer === undefined ? `${need} from ${c.source} needs your OK (not on the vetted list); ran without it` : `you chose to skip ${need}` };
    }
    const dest = join(target, need);
    if (existsSync(dest)) return { agent, need, status: 'refused', source: c.source, note: `${dest} exists but has no readable SKILL.md; left as it is` };
    await mkdir(target, { recursive: true });
    await cp(c.dir, dest, { recursive: true, dereference: true });
    // The pin: the installed bytes must be the bytes that were scanned.
    const got = await hashDir(dest);
    if (got !== sha256) {
      await rm(dest, { recursive: true, force: true });
      return { agent, need, status: 'refused', source: c.source, note: `${need} changed while it was being installed; removed` };
    }
    await pin(agent, need, { sha256, source: c.source, dir: dest, installedAt: new Date().toISOString() });
    const after = count + 1;
    const crowd = after > SKILL_CEILING ? `; ${agent} now has ${after} skills, past about ${SKILL_CEILING} it picks the wrong one more often: remove ones you do not use` : '';
    return { agent, need, status: 'installed', source: c.source, sha256, dir: dest, note: `installed ${need} for ${agent} from ${c.local ? c.source.replace(home, '~') : c.source}${crowd}` };
  } finally {
    if (c.cleanup) await rm(c.cleanup, { recursive: true, force: true });
  }
}

async function walk(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(full)));
    else if (entry.isFile() || (entry.isSymbolicLink() && statSync(full, { throwIfNoEntry: false })?.isFile())) out.push(full);
  }
  return out;
}
