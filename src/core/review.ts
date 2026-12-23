import { existsSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { loadConfig } from './config.js';
import { mergeBase, mergeBranch, removeWorktree, revParse } from './git.js';
import { logManager } from './log.js';
import { saveUnfinished } from './run.js';
import { RunStore } from './store.js';
import type { RunRecord } from './types.js';

const decisions = new Map<string, Promise<unknown>>();

export async function serializeDecision<T>(repo: string, key: string, operation: () => Promise<T>): Promise<T> {
  const lock = `${await realpath(repo)}:${key}`;
  const pending = (decisions.get(lock) ?? Promise.resolve()).catch(() => undefined).then(operation);
  decisions.set(lock, pending);
  try {
    return await pending;
  } finally {
    if (decisions.get(lock) === pending) decisions.delete(lock);
  }
}

export function stoppedProcess(pid: number | undefined): boolean {
  if (!pid || !Number.isSafeInteger(pid) || pid < 1) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

/** A lone run whose Noctis was closed or killed still says "running". Save its edits and mark it stopped. Plans resume their own parts. */
export async function settle(repo: string, run: RunRecord): Promise<RunRecord> {
  if (run.status !== 'running' || run.planId || !stoppedProcess(run.ownerPid)) return run;
  if (run.branch && existsSync(run.cwd)) await saveUnfinished(run);
  run.status = 'error';
  run.endedAt = new Date().toISOString();
  await new RunStore(repo).save(run);
  return run;
}

/** A person's decision on a finished run. Noctis never merges on its own. */
export async function decide(repo: string, id: string, keep: boolean, baseSha?: string): Promise<RunRecord> {
  return serializeDecision(repo, id, () => decideRun(repo, id, keep, baseSha));
}

async function decideRun(repo: string, id: string, keep: boolean, baseSha?: string): Promise<RunRecord> {
  const store = new RunStore(repo);
  const found = await store.get(id);
  if (!found) throw new Error(`No run ${id}. See "noctis runs".`);
  const run = await settle(repo, found);
  const verdict = keep ? 'kept' : 'dropped';
  if (run.status === verdict) {
    if (run.branch) await removeWorktree(repo, run.id, run.branch, true);
    return run;
  }
  if (run.status === 'kept' || run.status === 'dropped') throw new Error(`Run ${id} was already ${run.status}.`);
  if (run.status === 'running') throw new Error(`Run ${id} is still running.`);
  if (run.branch && keep) {
    const head = await revParse(repo, run.branch);
    const start = baseSha ?? run.startSha;
    const base = start ? await revParse(repo, start) : await mergeBase(repo, run.baseBranch ?? 'HEAD', head);
    await mergeBranch(repo, run.branch);
    run.keptChanges = { base, head };
  }
  run.status = verdict;
  await store.save(run);
  if (run.branch) await removeWorktree(repo, run.id, run.branch, true);
  await store.append(id, { t: Date.now(), kind: 'state', state: keep ? 'love' : 'idle', text: keep ? 'merged' : 'dropped' });
  // A lone run's keep or drop is the person's verdict. Plan parts are logged by decidePlan, and the
  // orchestrator's own clean-ups of failed runs are not verdicts, so both are skipped here.
  if (!run.planId) {
    const config = await loadConfig(repo).catch(() => undefined);
    await logManager(repo, { kind: 'verdict', runId: id, keep, harness: run.profile.harness, taskKind: run.kind, status: run.verify ? (run.verify.passed ? 'passed' : 'failed') : undefined }, config?.manager?.log !== false);
  }
  return run;
}
