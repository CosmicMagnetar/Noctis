import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { capture, type CaptureResult } from './exec.js';

async function git(cwd: string, ...args: string[]): Promise<string> {
  const res = await capture('git', args, { cwd });
  if (res.code !== 0) throw new Error(`git ${args.join(' ')} failed: ${res.stderr.trim() || res.stdout.trim()}`);
  return res.stdout.trim();
}

/** Git is not there. A Mac without Apple's tools has a `git` that only asks to install them. */
export function gitMissing(res: Pick<CaptureResult, 'code' | 'stderr'>): boolean {
  return (res.code === null && /ENOENT/.test(res.stderr)) || (res.code !== 0 && /xcode-select|xcrun: error|no developer tools/i.test(res.stderr));
}

export class GitMissingError extends Error {
  constructor() {
    super(`Noctis needs Git, and it is not installed. ${process.platform === 'darwin' ? 'Run: xcode-select --install' : process.platform === 'win32' ? 'Get it from https://git-scm.com' : 'Install the package named "git"'}`);
  }
}

export async function repoRoot(cwd: string): Promise<string> {
  const res = await capture('git', ['rev-parse', '--show-toplevel'], { cwd });
  if (gitMissing(res)) {
    if (!existsSync(cwd)) throw new Error('That folder does not exist.'); // Starting git there fails the same way.
    throw new GitMissingError();
  }
  if (/not a git repository/i.test(res.stderr)) throw new Error('This folder is not a git project. Open one, or run "git init" here and commit your files.');
  if (res.code !== 0) throw new Error(`git could not read this folder: ${res.stderr.trim() || res.stdout.trim()}`);
  return res.stdout.trim();
}

export async function currentBranch(repo: string): Promise<string> {
  const born = await capture('git', ['rev-parse', '-q', '--verify', 'HEAD'], { cwd: repo });
  if (born.code !== 0) throw new Error('This project has no commits yet, and agents work from your last commit. Run: git add -A && git commit -m "First commit"');
  return git(repo, 'rev-parse', '--abbrev-ref', 'HEAD');
}

export async function isClean(repo: string): Promise<boolean> {
  return (await git(repo, 'status', '--porcelain')).length === 0;
}

/** One isolated checkout per run. Not a security boundary, but it keeps parallel work apart. */
let worktreeLock: Promise<unknown> = Promise.resolve();

/**
 * One isolated checkout per run. Not a security boundary, but it keeps parallel work apart.
 * `base` lets a dependent subtask start from the branch of the work it builds on.
 * Creation is serialised: parallel `git worktree add` calls race on git's ref locks.
 */
export function createWorktree(repo: string, runId: string, base = 'HEAD'): Promise<{ path: string; branch: string }> {
  const next = worktreeLock.then(async () => {
    const branch = `kaizen/${runId}`;
    const path = join(repo, '.kaizen', 'worktrees', runId);
    await mkdir(join(repo, '.kaizen', 'worktrees'), { recursive: true });
    await git(repo, 'worktree', 'add', '-b', branch, path, base);
    return { path, branch };
  });
  worktreeLock = next.catch(() => undefined);
  return next;
}

/** Bring another run's branch into this checkout (a subtask that depends on two earlier ones). */
export async function mergeInto(cwd: string, branch: string): Promise<void> {
  await git(cwd, '-c', 'user.name=Noctis', '-c', 'user.email=noctis@localhost', 'merge', '--no-edit', '-q', branch);
}

/** Commit whatever the agent changed so the run is a reviewable, mergeable unit. */
export async function commitAll(cwd: string, message: string): Promise<boolean> {
  await git(cwd, 'add', '-A');
  if ((await git(cwd, 'status', '--porcelain')).length === 0) return false;
  await git(cwd, '-c', 'user.name=Noctis', '-c', 'user.email=noctis@localhost', 'commit', '-q', '-m', message);
  return true;
}

/** Save tracked and untracked edits without changing the abandoned checkout or its index. */
export async function snapshotWorktree(cwd: string, branch: string): Promise<string | undefined> {
  if (await currentBranch(cwd) !== branch) throw new Error('The interrupted checkout is on a different branch.');
  if (await isClean(cwd)) return undefined;
  const head = await revParse(cwd, 'HEAD');
  const scratch = await mkdtemp(join(tmpdir(), 'ellery-index-'));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: join(scratch, 'index') };
    const indexed = async (...args: string[]): Promise<string> => {
      const result = await capture('git', args, { cwd, env });
      if (result.code !== 0) throw new Error(result.stderr.trim() || 'Could not save the interrupted checkout.');
      return result.stdout.trim();
    };
    await indexed('read-tree', head);
    await indexed('add', '-A');
    const tree = await indexed('write-tree');
    if (tree === await indexed('rev-parse', '--verify', head + '^{tree}')) return undefined;
    return indexed('-c', 'user.name=Noctis', '-c', 'user.email=noctis@localhost',
      'commit-tree', tree, '-p', head, '-m', 'noctis: recover interrupted edits');
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function diffStat(repo: string, base: string, branch: string): Promise<{ files: number; insertions: number; deletions: number }> {
  const out = await git(repo, 'diff', '--shortstat', `${base}...${branch}`);
  const num = (re: RegExp) => Number(out.match(re)?.[1] ?? 0);
  return { files: num(/(\d+) files? changed/), insertions: num(/(\d+) insertions?/), deletions: num(/(\d+) deletions?/) };
}

/** The full diff of a run's checkout since `from`, for a reviewer to read. */
export async function diffText(cwd: string, from: string): Promise<string> {
  return git(cwd, 'diff', '--no-color', '--no-ext-diff', from, 'HEAD');
}

export async function mergeBase(repo: string, base: string, head: string): Promise<string> {
  return git(repo, 'merge-base', base, head);
}

export async function mergeBranch(repo: string, branch: string): Promise<void> {
  const merging = async () => (await capture('git', ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd: repo })).code === 0;
  if (await merging()) throw new Error('A merge is already in progress in this repo. Finish it or run "git merge --abort", then try again.');
  const r = await capture('git', ['-c', 'user.name=Noctis', '-c', 'user.email=noctis@localhost', 'merge', '--no-ff', '-q', '-m', `noctis: merge ${branch}`, branch], { cwd: repo });
  if (r.code === 0) return;
  const files = (await capture('git', ['diff', '--name-only', '--diff-filter=U'], { cwd: repo })).stdout.split('\n').filter(Boolean);
  if (await merging()) await git(repo, 'merge', '--abort');
  if (files.length) throw new Error(`Nothing was merged: ${branch} conflicts with newer changes in ${files.join(', ')}. The work is still on that branch. To resolve it yourself: git merge ${branch}`);
  const blocked = r.stderr.match(/would be overwritten by merge:\n((?:\t.*\n)+)/)?.[1]?.trim().split(/\n\t/);
  if (blocked) throw new Error(`Nothing was merged: you have unsaved changes in ${blocked.join(', ')}. Commit or stash them, then try again.`);
  throw new Error(`Nothing was merged: ${r.stderr.trim() || r.stdout.trim()}`);
}

/** Apply the whole prepared result in one Git operation. A diverged target fails cleanly. */
export async function applyPreparedMerge(repo: string, head: string): Promise<void> {
  await git(repo, 'merge', '--ff-only', '-q', head);
}

export async function removeWorktree(repo: string, runId: string, branch: string, deleteBranch: boolean): Promise<void> {
  const path = join(repo, '.kaizen', 'worktrees', runId);
  await capture('git', ['worktree', 'remove', '--force', path], { cwd: repo });
  if (deleteBranch) await capture('git', ['branch', '-D', branch], { cwd: repo });
}

/**
 * Merge `branches` in order onto a scratch checkout of HEAD, without touching the real one.
 * Says which branch would conflict, and on which files, before anything is merged for real.
 */
export async function trialMerge(repo: string, branches: string[], id: string, verify?: (checkout: string) => Promise<void>): Promise<{ ok: true; head: string } | { ok: false; branch: string; files: string[] }> {
  const path = join(repo, '.kaizen', 'worktrees', `trial-${id}`);
  await mkdir(join(repo, '.kaizen', 'worktrees'), { recursive: true });
  await git(repo, 'worktree', 'add', '--detach', path, 'HEAD');
  try {
    for (const b of branches) {
      const r = await capture('git', ['-c', 'user.name=Noctis', '-c', 'user.email=noctis@localhost', 'merge', '--no-ff', '--no-edit', '-q', b], { cwd: path });
      if (r.code !== 0) {
        const files = (await capture('git', ['diff', '--name-only', '--diff-filter=U'], { cwd: path })).stdout.split('\n').filter(Boolean);
        await capture('git', ['merge', '--abort'], { cwd: path });
        return { ok: false, branch: b, files };
      }
    }
    const head = await revParse(path, 'HEAD');
    if (verify) {
      await verify(path);
      if (await revParse(path, 'HEAD') !== head) throw new Error('Verification moved the prepared commit. Nothing was merged.');
    }
    return { ok: true, head };
  } finally {
    await capture('git', ['worktree', 'remove', '--force', path], { cwd: repo });
  }
}

/** Merge, and if it conflicts, commit the conflict markers so an agent can resolve them. Returns the conflicted files. */
export async function mergeKeepingMarkers(cwd: string, branch: string): Promise<string[]> {
  const r = await capture('git', ['-c', 'user.name=Noctis', '-c', 'user.email=noctis@localhost', 'merge', '--no-ff', '--no-edit', '-q', branch], { cwd });
  if (r.code === 0) return [];
  const files = (await capture('git', ['diff', '--name-only', '--diff-filter=U'], { cwd })).stdout.split('\n').filter(Boolean);
  await git(cwd, 'add', '-A');
  await git(cwd, '-c', 'user.name=Noctis', '-c', 'user.email=noctis@localhost', 'commit', '-q', '--no-verify', '-m', `noctis: merge ${branch} (conflicts left for the agent)`);
  return files;
}

// ---------- moving work between Noctis nodes ----------

export async function revParse(repo: string, ref: string): Promise<string> {
  return git(repo, 'rev-parse', '--verify', `${ref}^{commit}`);
}

export async function hasCommit(repo: string, sha: string): Promise<boolean> {
  if (!/^[0-9a-f]{7,64}$/i.test(sha)) return false;
  return (await capture('git', ['cat-file', '-e', `${sha}^{commit}`], { cwd: repo })).code === 0;
}

/**
 * Write a git bundle holding `sha` (and its history, minus `exclude`) under a temporary ref, so a
 * node can fetch it without a shared remote such as GitHub.
 */
export async function bundleCommit(repo: string, sha: string, file: string, exclude?: string): Promise<void> {
  const ref = `refs/kaizen-out/${sha.slice(0, 12)}-${Date.now().toString(36)}`;
  await git(repo, 'update-ref', ref, sha);
  try {
    await git(repo, 'bundle', 'create', '-q', file, ref, ...(exclude ? [`^${exclude}`] : []));
  } finally {
    await capture('git', ['update-ref', '-d', ref], { cwd: repo });
  }
}

/** Fetch every ref in a bundle into `refs/<prefix>/…`; returns the commit the bundle's first ref points at. */
export async function fetchBundle(repo: string, file: string, prefix: string): Promise<string> {
  await git(repo, 'bundle', 'verify', '-q', file);
  const heads = (await git(repo, 'bundle', 'list-heads', file)).split('\n').filter(Boolean);
  if (!heads.length) throw new Error('empty bundle');
  await git(repo, 'fetch', '-q', '--no-tags', file, `+refs/*:refs/${prefix}/*`);
  return heads[0]!.split(/\s+/)[0]!;
}
