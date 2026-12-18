import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { capture } from '../core/exec.js';
import { gauges } from '../core/ledger.js';
import { getPlan, latestPlan } from '../core/orchestrate.js';
import { RunStore } from '../core/store.js';
import type { DoctorReport } from '../core/doctor.js';
import type { AgentProfiles } from '../core/profiles.js';
import type { HarnessId } from '../core/types.js';
import { exclusions } from '../core/exclude.js';
import { discoverMcp, discoverSkills, foundSkillsText } from '../skills/discover.js';
import { addSkill, GLOBAL_STORE, globalTargets, importSkills, linkSkills, listSkills, portabilityNote, projectTargets } from '../skills/store.js';
import { fuelRow } from './fuel.js';
import { highlight, MD_COLORS, painter } from './markdown.js';
export { atWord } from './editor.js';
import { authText } from './report.js';

/**
 * The terminal app's own commands (/usage, /skills, /agents, /diff, /run @agent) and @file mentions,
 * kept apart from the Ink view so they can be tested. Each command returns the text to show.
 */

// ---- /run @agent ----

/** "/run @codex fix the parser" -> the agent to use, if one is named and drivable, and the task. */
export function parseRunTarget(rest: string, agents: Iterable<string>): { harness?: HarnessId; task: string; unknown?: string } {
  const m = rest.trim().match(/^@([\w.-]+)\s+([\s\S]*)$/);
  if (!m) return { task: rest.trim() };
  const name = m[1]!.toLowerCase();
  if ([...agents].includes(name)) return { harness: name, task: m[2]!.trim() };
  return { task: rest.trim(), unknown: name };
}

// ---- @file mentions ----

/**
 * What Tab puts after "@": the only matching path, else the longest prefix all matches share.
 * Paths starting with what is typed come first; a match anywhere in the path counts when none do.
 */
export function completeMention(word: string, files: string[]): string | undefined {
  const lower = word.toLowerCase();
  let hits = files.filter((f) => f.toLowerCase().startsWith(lower));
  if (!hits.length && word) hits = files.filter((f) => f.toLowerCase().includes(lower));
  if (!hits.length) return undefined;
  if (hits.length === 1) return hits[0];
  let p = hits[0]!;
  for (const f of hits) while (!f.startsWith(p)) p = p.slice(0, -1);
  return p.length > word.length ? p : undefined;
}

/** Matching paths for the hint under the prompt, at most `max`. */
export function mentionMatches(word: string, files: string[], max = 6): string[] {
  const lower = word.toLowerCase();
  const starts = files.filter((f) => f.toLowerCase().startsWith(lower));
  return (starts.length ? starts : files.filter((f) => f.toLowerCase().includes(lower))).slice(0, max);
}

/**
 * "@src/a.ts" in a message: files that exist are listed for Kai and the agents after the message;
 * ones that do not are reported back. An "@" inside a word (an email address) is not a mention.
 */
export function expandMentions(text: string, exists: (path: string) => boolean): { text: string; files: string[]; missing: string[] } {
  const files: string[] = [];
  const missing: string[] = [];
  for (const m of text.matchAll(/(?:^|\s)@([^\s@]+)/g)) {
    const path = m[1]!.replace(/[,.;:!?)]+$/, '');
    if (!path || files.includes(path) || missing.includes(path)) continue;
    (exists(path) ? files : missing).push(path);
  }
  if (!files.length) return { text, files, missing };
  return { text: `${text}\n\nFiles to look at: ${files.join(', ')}`, files, missing };
}

/** Files git knows in this repo (tracked and untracked, not ignored), for @ completion. */
export async function repoFiles(repo: string): Promise<string[]> {
  const r = await capture('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: repo });
  return r.code === 0 ? r.stdout.split('\n').filter(Boolean).slice(0, 20_000) : [];
}

export const fileExists = (repo: string) => (path: string) => existsSync(resolve(repo, path));

// ---- /usage ----

export async function usageText(harnesses: HarnessId[], lowPct?: number): Promise<string> {
  const list = await gauges(harnesses, { lowPct });
  if (!list.length) return 'No drivable agents found.';
  return [...list.map((g) => fuelRow(g)), '', 'Used share of each limit window, from what the agents report plus Noctis\'s own runs.'].join('\n  ');
}

// ---- /agents ----

export function agentsText(r: DoctorReport, profiles?: AgentProfiles): string {
  const found = r.clis.filter((c) => c.installed);
  if (!found.length) return 'No coding agents found. Install Claude Code, Codex or OpenCode.';
  const rows = found.map((c) => {
    const good = c.drivable ? profiles?.[c.id]?.goodAt?.slice(0, 4).join(' · ') || 'drives' : 'detected, not driven';
    return `${(c.drivable ? '●' : '○')} ${c.id.padEnd(12)} ${(c.version ?? '').padEnd(10)} ${authText(c).text.padEnd(30).slice(0, 30)} ${good}`;
  });
  return [...rows, '', '/run @<agent> <task> sends one task to that agent and skips routing.'].join('\n  ');
}

// ---- /skills ----

export async function skillsText(repo: string | undefined, args: string[], home?: string): Promise<string> {
  const store = repo ? join(repo, '.agents', 'skills') : GLOBAL_STORE;
  const targets = repo ? projectTargets(repo) : globalTargets();
  const [sub = 'list', arg] = args;
  if (sub === 'add') {
    if (!arg) return 'Usage: /skills add <folder with a SKILL.md>';
    const s = await addSkill(resolve(repo ?? process.cwd(), arg), store);
    await linkSkills(store, targets);
    return `Installed ${s.name} into ${store} and linked it for every agent.`;
  }
  if (sub === 'sync') {
    // Skills written straight into an agent's own folder (~/.claude/skills) join the shared store first.
    const imported = (await importSkills(targets, store)).filter((r) => r.status !== 'exists');
    // A real folder that was just copied stays where it is, so its link is "skipped": not news.
    const copied = new Set(imported.filter((r) => r.status === 'imported').map((r) => join(r.from, r.name)));
    const changed = (await linkSkills(store, targets)).filter((r) => r.status !== 'exists' && !copied.has(r.target));
    const lines = [
      ...imported.map((r) => r.status === 'imported' ? `imported ${r.name} from ${r.from}` : `refused  ${r.name}: ${r.why}`),
      ...changed.map((r) => `${r.status.padEnd(8)} ${r.target}`),
    ];
    return lines.length ? ['Skills synced:', ...lines].join('\n  ') : 'Skills already shared and linked for every agent.';
  }
  if (sub !== 'list' && sub !== 'found') return 'Usage: /skills [list | found | add <folder> | sync]';
  // What Claude Code and Codex already have: skills, commands, prompts, plugins and MCP servers.
  const ex = exclusions(repo);
  const found = foundSkillsText(await discoverSkills({ repo, home, exclude: ex }), await discoverMcp({ repo, home, exclude: ex }));
  if (sub === 'found') return found;
  const list = await listSkills(store);
  if (!list.length) return [`No skills in ${store} yet. /skills add <folder> installs one for every agent.`, '', found].join('\n  ');
  const lines = list.flatMap((s) => {
    const note = portabilityNote(s.extraKeys);
    return [`${s.problems.length ? '✗' : '✓'} ${s.name.padEnd(22)} ${s.description.slice(0, 70)}`, ...s.problems.map((p) => `    ${p}`), ...(note ? [`    ${note}`] : [])];
  });
  if (list.length > 20) lines.push('', `${list.length} skills: agents pick the wrong one more often past about 20. Consider trimming.`);
  return [store, ...lines, '', found].join('\n  ');
}

// ---- /diff ----

const MAX_PATCH_LINES = 120;

async function branchDiff(repo: string, base: string, branch: string): Promise<string[]> {
  const stat = await capture('git', ['diff', '--stat', `${base}...${branch}`], { cwd: repo });
  if (stat.code !== 0) return [`could not diff ${branch}: ${stat.stderr.trim().split('\n')[0]}`];
  const patch = await capture('git', ['diff', `${base}...${branch}`], { cwd: repo });
  const lines = patch.stdout.split('\n');
  const cut = lines.length > MAX_PATCH_LINES ? [...lines.slice(0, MAX_PATCH_LINES), `… ${lines.length - MAX_PATCH_LINES} more lines: git diff ${base}...${branch}`] : lines;
  return [stat.stdout.trimEnd() || '(no changes)', '', ...cut];
}

/** The changes waiting for /keep: the given plan or run, else the latest finished plan, else the latest finished run. */
export async function diffText(repo: string, arg?: string): Promise<string> {
  const plan = arg?.startsWith('plan-') ? await getPlan(repo, arg) : !arg ? await latestPlan(repo) : undefined;
  if (plan && (arg || plan.status === 'done')) {
    const parts = plan.subtasks.filter((s) => s.branch && s.status === 'passed');
    if (!parts.length) return `${plan.id}: no verified part has changes to show.`;
    const out = [`${plan.id}: ${parts.length} verified part${parts.length === 1 ? '' : 's'}`];
    for (const s of parts) out.push('', `── ${s.id} · ${s.title} (${s.branch})`, ...(await branchDiff(repo, 'HEAD', s.branch!)));
    return out.join('\n  ');
  }
  const store = new RunStore(repo);
  const run = arg ? await store.get(arg) : (await store.list(20)).find((r) => (r.status === 'passed' || r.status === 'failed') && r.branch);
  if (!run) return arg ? `No run or plan called ${arg}.` : 'Nothing is waiting for keep or drop.';
  if (!run.branch) return `${run.id} changed nothing in a branch.`;
  return [`${run.id} · ${run.status} · ${run.branch}`, '', ...(await branchDiff(repo, run.baseBranch ?? 'HEAD', run.branch))].join('\n  ');
}

/** The files a finished branch changed, for the side panel. Empty when git cannot tell. */
export async function changedFiles(repo: string, base: string, branch: string): Promise<string[]> {
  const r = await capture('git', ['diff', '--name-only', `${base}...${branch}`], { cwd: repo });
  return r.code === 0 ? r.stdout.split('\n').filter(Boolean) : [];
}

// ---- diff preview and the token meter ----

/** A short coloured look at a finished run's changes: the stat line and the first lines of the patch. */
export async function diffPreview(repo: string, base: string, branch: string, maxLines = 16, color = !process.env.NO_COLOR): Promise<string> {
  const p = painter(color);
  const stat = await capture('git', ['diff', '--shortstat', `${base}...${branch}`], { cwd: repo });
  const patch = await capture('git', ['diff', '--unified=1', `${base}...${branch}`], { cwd: repo });
  if (stat.code !== 0 || patch.code !== 0 || !stat.stdout.trim()) return '';
  const body = patch.stdout.split('\n').filter((l) => !/^(diff --git|index |--- |\+\+\+ )/.test(l));
  const shown = body.slice(0, maxLines).map((l) => `${p.fg(MD_COLORS.dim, '│')} ${highlight(l, 'diff', p)}`);
  const more = body.length > maxLines ? [p.fg(MD_COLORS.dim, `╰─ ${body.length - maxLines} more lines · /diff for all`)] : [p.fg(MD_COLORS.dim, '╰─ /diff for all')];
  return [p.fg(MD_COLORS.dim, `╭─ ${stat.stdout.trim()}`), ...shown, ...more].join('\n  ');
}

export const kTok = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

/**
 * "52k tok · 77% off Claude": the tokens agents spent this session, and the share that did not
 * come out of Claude's limits. Empty until something ran.
 */
export function tokenMeter(spent: Record<string, number>): string {
  const total = Object.values(spent).reduce((a, b) => a + b, 0);
  if (!total) return '';
  const off = Math.round(((total - (spent.claude ?? 0)) / total) * 100);
  return `${kTok(total)} tok · ${off}% off Claude`;
}
