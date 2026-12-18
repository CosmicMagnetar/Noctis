import { capture } from './exec.js';
import { diffStat, removeWorktree } from './git.js';
import { getPlan, savePlan } from './orchestrate.js';
import { RunStore } from './store.js';

/**
 * Fixes asked for from the review pane: the person comments on one line of a part's diff, the agent
 * that wrote the part fixes it on top of its own branch, and a fix that verifies joins the part.
 */

export interface FixRequest {
  /** The part's title, so the agent knows which of its changes this is about. */
  title: string;
  file: string;
  line?: number;
  /** The text of that line, as the person saw it. */
  code?: string;
  text: string;
}

export function fixPrompt(r: FixRequest): string {
  return [
    `A reviewer read your change "${r.title}" and asks for a fix.`,
    `File: ${r.file}${r.line ? `, line ${r.line}` : ''}`,
    r.code?.trim() ? `That line: ${r.code.trim().slice(0, 300)}` : '',
    `Reviewer: ${r.text}`,
    'Your earlier work on this is already committed in this checkout. Make the change asked for and keep the rest of the work as it is.',
  ].filter(Boolean).join('\n');
}

/** Where a branch is checked out, if any worktree has it. */
async function worktreeOf(repo: string, branch: string): Promise<string | undefined> {
  const r = await capture('git', ['worktree', 'list', '--porcelain'], { cwd: repo });
  let path: string | undefined;
  for (const line of r.stdout.split('\n')) {
    if (line.startsWith('worktree ')) path = line.slice(9);
    else if (line === `branch refs/heads/${branch}`) return path;
  }
  return undefined;
}

const git = (cwd: string, ...args: string[]) => capture('git', args, { cwd });

export interface FoldTarget {
  /** The run that made the part. */
  runId: string;
  /** Set when the part belongs to a plan: its diff there is counted again. */
  planId?: string;
  partId?: string;
}

/**
 * A fix that verified joins the part it fixes: the part's branch moves forward to the fix's commit
 * (a fast-forward, inside the part's own checkout when it still has one, so that checkout stays
 * true), its diff is counted again, and the fix run is marked kept so it does not sit in the Review
 * lane as a second card. A fix that did not verify is left as its own card to look at.
 */
export async function foldFix(repo: string, target: FoldTarget, fixRunId: string): Promise<{ ok: true } | { ok: false; why: string }> {
  const store = new RunStore(repo);
  const [fix, part] = await Promise.all([store.get(fixRunId), store.get(target.runId)]);
  if (!fix?.branch || !part) return { ok: false, why: 'the fix or its part is gone' };
  if (fix.status !== 'passed') return { ok: false, why: `the fix ${fix.status === 'failed' ? 'did not pass verify' : 'stopped'}` };
  const plan = target.planId ? await getPlan(repo, target.planId) : undefined;
  const sub = plan?.subtasks.find((s) => s.id === target.partId);
  const branch = sub?.branch ?? part.branch;
  if (!branch) return { ok: false, why: 'the part has no branch' };
  if ((await git(repo, 'merge-base', '--is-ancestor', branch, fix.branch)).code !== 0) return { ok: false, why: `${branch} moved since the fix started` };

  const wt = await worktreeOf(repo, branch);
  const moved = wt
    ? await git(wt, 'merge', '--ff-only', '-q', fix.branch)
    : await git(repo, 'branch', '-f', branch, fix.branch);
  if (moved.code !== 0) return { ok: false, why: (moved.stderr || moved.stdout).trim().split('\n')[0] || `could not move ${branch}` };

  await removeWorktree(repo, fix.id, fix.branch, true).catch(() => undefined);
  const diff = await diffStat(repo, part.baseBranch ?? 'HEAD', branch).catch(() => undefined);
  if (diff) {
    await store.save({ ...part, diff });
    if (plan && sub) {
      sub.diff = diff;
      await savePlan(repo, plan);
    }
  }
  await store.save({ ...fix, status: 'kept', branch: undefined, summary: `Folded into ${sub?.title ?? part.title ?? part.id} (${branch}).${fix.summary ? `\n${fix.summary}` : ''}` });
  return { ok: true };
}
