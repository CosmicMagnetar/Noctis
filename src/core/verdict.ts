import { decidePlan, latestPlan } from './orchestrate.js';
import { decide } from './review.js';
import { RunStore } from './store.js';

/** `/keep` or `/drop`, with an optional plan or run id. */
export const VERDICT = /^\s*\/(keep|drop)(?:\s+(\S+))?\s*$/i;

/**
 * The person's keep or drop, from any surface (terminal, phone, browser, scripts): the given plan or
 * run, else the latest finished plan, else the latest run that is waiting for a decision.
 */
export async function keepOrDrop(repo: string, keep: boolean, arg?: string): Promise<{ text: string; target: string }> {
  const plan = !arg ? await latestPlan(repo) : undefined;
  const planId = arg?.startsWith('plan-') ? arg : plan?.status === 'done' ? plan.id : undefined;
  if (planId) {
    const p = await decidePlan(repo, planId, keep);
    const n = p.subtasks.filter((s) => s.status === 'kept').length;
    return { target: p.id, text: keep ? `Merged ${n} verified part${n === 1 ? '' : 's'} of ${p.id}.` : `Dropped ${p.id}.` };
  }
  const target = arg ?? (await new RunStore(repo).list(20)).find((r) => r.status === 'passed' || r.status === 'failed')?.id;
  if (!target) throw new Error('Nothing is waiting for keep or drop.');
  const r = await decide(repo, target, keep);
  return { target: r.id, text: keep ? (r.branch ? `Merged ${r.branch} into ${r.baseBranch}.` : `Kept ${r.id}.`) : `Dropped ${r.id}.` };
}
