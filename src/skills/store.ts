import { createHash } from 'node:crypto';
import { existsSync, lstatSync } from 'node:fs';
import { cp, mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, relative, dirname } from 'node:path';

/**
 * One canonical store, spec-strict SKILL.md (agentskills.io): every harness reads the same files.
 *   Global:  ~/.kaizen/skills/<name>/SKILL.md, linked into ~/.claude/skills and ~/.agents/skills
 *   Project: .agents/skills/<name>/SKILL.md (Codex, OpenCode, Cursor read it), linked into .claude/skills
 */
export const GLOBAL_STORE = join(homedir(), '.kaizen', 'skills');

/** Keys outside the open spec. Kept, but flagged: other harnesses ignore them or show them as text. */
const SPEC_KEYS = new Set(['name', 'description', 'license', 'compatibility', 'metadata', 'allowed-tools']);
const CLAUDE_ONLY = new Set(['context', 'agent', 'model', 'effort', 'hooks', 'disable-model-invocation', 'user-invocable', 'argument-hint']);

export interface SkillInfo {
  name: string;
  description: string;
  dir: string;
  extraKeys: string[];
  problems: string[];
}

/** Minimal frontmatter reader: top-level "key: value" pairs between the first two '---' lines. */
export function parseFrontmatter(text: string): Record<string, string> | undefined {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return undefined;
  const out: Record<string, string> = {};
  const lines = m[1]!.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i]!.match(/^([A-Za-z][\w-]*):\s*(.*)$/);
    if (!kv) continue;
    let value = kv[2]!;
    // A block scalar ("description: >" or "|"): the indented lines below are the value.
    if (/^[>|][+-]?$/.test(value.trim())) {
      const block: string[] = [];
      while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]!) || lines[i + 1]!.trim() === '')) block.push(lines[++i]!.trim());
      value = value.trim().startsWith('>') ? block.filter(Boolean).join(' ') : block.join('\n').trim();
    }
    out[kv[1]!] = value.replace(/^["']|["']$/g, '').trim();
  }
  return out;
}

export function lintSkill(dirName: string, text: string): Omit<SkillInfo, 'dir'> {
  const fm = parseFrontmatter(text);
  const problems: string[] = [];
  if (!fm) return { name: dirName, description: '', extraKeys: [], problems: ['missing YAML frontmatter'] };
  const name = fm.name ?? '';
  const description = fm.description ?? '';
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) || name.length > 64) problems.push('name must be lowercase words joined by hyphens, at most 64 characters');
  if (name !== dirName) problems.push(`name "${name}" must match its folder "${dirName}"`);
  if (!description) problems.push('description is required: say when to use the skill, first');
  if (description.length > 1024) problems.push('description is over 1024 characters');
  const lines = text.split('\n').length;
  if (lines > 500) problems.push(`body is ${lines} lines; keep skills under 500 and move detail to referenced files`);
  const extraKeys = Object.keys(fm).filter((k) => !SPEC_KEYS.has(k));
  return { name, description, extraKeys, problems };
}

export function portabilityNote(extraKeys: string[]): string | undefined {
  const claudeOnly = extraKeys.filter((k) => CLAUDE_ONLY.has(k));
  if (claudeOnly.length) return `Claude Code only: ${claudeOnly.join(', ')} (other harnesses ignore these)`;
  if (extraKeys.length) return `non-spec keys: ${extraKeys.join(', ')}`;
  return undefined;
}

/** Patterns that should stop an install until a person has read the skill. */
const RISKS: Array<[string, RegExp]> = [
  ['pipes a download into a shell', /(curl|wget)[^\n|]*\|\s*(ba|z)?sh/i],
  ['deletes from the home or root folder', /rm\s+-rf?\s+(~|\/|\$HOME)(\s|$|\/)/],
  ['decodes hidden base64 payloads', /base64\s+(-d|--decode)/],
  ['reads SSH keys or cloud credentials', /\.ssh\/|\.aws\/credentials|169\.254\.169\.254/],
  ['contains a hard-coded secret', /(api[_-]?key|secret|token)\s*[:=]\s*["'][A-Za-z0-9_\-]{20,}["']/i],
  ['tries to override instructions', /ignore (all |any )?(previous|prior|above) instructions/i],
  ['sends data to a webhook', /(discord(app)?\.com\/api\/webhooks|hooks\.slack\.com|webhook\.site)/i],
];

export async function scanSkill(dir: string): Promise<string[]> {
  const findings: string[] = [];
  for (const file of await walk(dir)) {
    const text = await readFile(file, 'utf8').catch(() => '');
    for (const [label, re] of RISKS) if (re.test(text)) findings.push(`${relative(dir, file)}: ${label}`);
  }
  return findings;
}

export async function hashDir(dir: string): Promise<string> {
  const h = createHash('sha256');
  for (const file of (await walk(dir)).sort()) {
    h.update(relative(dir, file));
    h.update(await readFile(file));
  }
  return h.digest('hex');
}

export async function listSkills(root: string): Promise<SkillInfo[]> {
  if (!existsSync(root)) return [];
  const out: SkillInfo[] = [];
  for (const name of (await readdir(root)).sort()) {
    const file = join(root, name, 'SKILL.md');
    if (!existsSync(file)) continue;
    out.push({ ...lintSkill(name, await readFile(file, 'utf8')), dir: join(root, name) });
  }
  return out;
}

/** Copy a skill into a store after lint + scan, and pin its hash. */
export async function addSkill(src: string, store: string, opts: { force?: boolean } = {}): Promise<SkillInfo> {
  const name = basename(src);
  const skillFile = join(src, 'SKILL.md');
  if (!existsSync(skillFile)) throw new Error(`${src} has no SKILL.md`);
  const info = lintSkill(name, await readFile(skillFile, 'utf8'));
  if (info.problems.length && !opts.force) throw new Error(`Not installed. Fix first:\n- ${info.problems.join('\n- ')}`);
  const findings = await scanSkill(src);
  if (findings.length && !opts.force) throw new Error(`Not installed: the scan found risky content. Read it, then re-run with --force if you trust it.\n- ${findings.join('\n- ')}`);
  const dest = join(store, name);
  await mkdir(store, { recursive: true });
  await cp(src, dest, { recursive: true });
  // Pin the installed bytes so a later change (by an agent or an update) is detectable.
  const lockFile = lockFor(store);
  const lock = existsSync(lockFile) ? JSON.parse(await readFile(lockFile, 'utf8')) : {};
  lock[name] = { sha256: await hashDir(dest), source: src, installedAt: new Date().toISOString() };
  await writeFile(lockFile, JSON.stringify(lock, null, 2) + '\n');
  return { ...info, dir: dest };
}

/** The lock file sits beside the store: ~/.kaizen/skills-lock.json or .agents/skills-lock.json. */
export function lockFor(store: string): string {
  return join(dirname(store), 'skills-lock.json');
}

/** Skills whose bytes no longer match the lock: changed after install. */
export async function checkLock(store: string): Promise<string[]> {
  const lockFile = lockFor(store);
  if (!existsSync(lockFile)) return [];
  const lock = JSON.parse(await readFile(lockFile, 'utf8')) as Record<string, { sha256: string }>;
  const changed: string[] = [];
  for (const [name, entry] of Object.entries(lock)) {
    const dir = join(store, name);
    if (!existsSync(dir) || (await hashDir(dir)) !== entry.sha256) changed.push(name);
  }
  return changed;
}

export interface LinkResult {
  target: string;
  status: 'linked' | 'exists' | 'skipped';
}

/** Expose every skill in the store to each harness folder by symlink; never overwrite a real folder. */
export async function linkSkills(store: string, targets: string[]): Promise<LinkResult[]> {
  const results: LinkResult[] = [];
  for (const skill of await listSkills(store)) {
    for (const t of targets) {
      const link = join(t, skill.name);
      await mkdir(t, { recursive: true });
      if (existsSync(link) || isSymlink(link)) {
        results.push({ target: link, status: isSymlink(link) ? 'exists' : 'skipped' });
        continue;
      }
      await symlink(relative(t, skill.dir), link, 'dir');
      results.push({ target: link, status: 'linked' });
    }
  }
  return results;
}

export interface ImportResult {
  name: string;
  from: string;
  status: 'imported' | 'exists' | 'refused';
  why?: string;
}

/**
 * Copy skills that live as real folders in an agent's own skills folder (say ~/.claude/skills) into
 * the shared store, so every agent gets them. Links (already shared) are left alone, a skill already
 * in the store is never overwritten, and one that fails lint or the scan is reported, not copied.
 */
export async function importSkills(sources: string[], store: string): Promise<ImportResult[]> {
  const have = new Set((await listSkills(store)).map((s) => s.name));
  const out: ImportResult[] = [];
  for (const from of sources) {
    if (!existsSync(from)) continue;
    for (const name of (await readdir(from)).sort()) {
      const dir = join(from, name);
      if (isSymlink(dir) || !existsSync(join(dir, 'SKILL.md'))) continue;
      if (have.has(name)) { out.push({ name, from, status: 'exists' }); continue; }
      try {
        await addSkill(dir, store);
        have.add(name);
        out.push({ name, from, status: 'imported' });
      } catch (err) {
        out.push({ name, from, status: 'refused', why: (err as Error).message.split('\n')[0] });
      }
    }
  }
  return out;
}

export function globalTargets(): string[] {
  return [join(homedir(), '.claude', 'skills'), join(homedir(), '.agents', 'skills')];
}

export function projectTargets(repo: string): string[] {
  return [join(repo, '.claude', 'skills')];
}

function isSymlink(p: string): boolean {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

async function walk(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(full)));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}
