import type { KaizenConfig } from './config.js';
import type { AgentProfiles } from './profiles.js';
import { decide } from './review.js';
import { RunStore } from './store.js';
import type { Profile, RunRecord, TaskKind } from './types.js';
import { diffStat } from './git.js';

/**
 * Start code work on a cheaper model and move up only when a check fails. It pays off as long as the
 * cheaper model passes often enough, and only a check can tell: so callers use this only where tests or
 * a review will judge the result and the strong model still gets its turn.
 */
const CHEAPER: Partial<Record<TaskKind, Record<string, string>>> = { implement: { opus: 'sonnet' }, debug: { opus: 'sonnet' } };

/** The profile to start with. A model the person set, in the config or an agent's profile, always stays. */
export function cheapStart(p: Profile, kind: TaskKind, config: Pick<KaizenConfig, 'startCheap' | 'profiles'>, agents?: AgentProfiles): Profile {
  const model = p.harness === 'claude' && p.model ? CHEAPER[kind]?.[p.model] : undefined;
  if (!model || p.readOnly || config.startCheap === false || config.profiles[kind]?.model || agents?.[p.harness]?.model?.default) return p;
  return { ...p, model, climbTo: p.model };
}

/** The strong model for a profile that started cheap. */
export function climb({ climbTo, ...p }: Profile): Profile {
  return climbTo ? { ...p, model: climbTo } : p;
}

export interface Climb {
  repo: string;
  task: string;
  profile: Profile;
  signal?: AbortSignal;
  /** The person's hard stop for one run: both tries together stay within it. */
  maxBudgetUsd?: number;
  execute(profile: Profile, more: { task: string; after?: string[]; continues?: boolean; title?: string; maxBudgetUsd?: number }): Promise<RunRecord>;
  onClimb?(from: Profile, to: Profile, run: RunRecord): void;
}

/**
 * A lone run that started cheap: when its checks fail, the strong model carries on from its branch.
 * The result covers both tries, and only one run is left to keep or drop. (In a plan, the retry in
 * orchestrate.ts does this.)
 */
export async function runAndClimb(o: Climb): Promise<RunRecord> {
  const first = await o.execute(o.profile, { task: o.task });
  // Only a failed check is the model's doing: a crash, a limit or a refused command would stop the strong one too.
  if (!o.profile.climbTo || first.status !== 'failed' || first.blocked || o.signal?.aborted) return first;
  const left = o.maxBudgetUsd ? o.maxBudgetUsd - (first.usage?.costUsd ?? 0) : undefined;
  if (left !== undefined && left < 0.01) return first;
  const strong = climb(o.profile);
  o.onClimb?.(o.profile, strong, first);
  const built = Boolean(first.branch && first.diff?.files);
  const why = first.verify && !first.verify.passed ? `\`${first.verify.command}\` failed:\n${first.verify.tail.slice(-1500)}` : first.summary?.slice(0, 600) ?? '';
  const task = built
    ? `${o.task}\n\nAn earlier try at this is already committed in this checkout but did not pass. ${why}\nKeep what is right, fix what is wrong and finish the task.`
    : o.task;
  // Nobody reviews a lone run. When its tests already passed and the agent still left work undone, a
  // second try that changes nothing and says it could not is no pass, so only failed tests count as `continues`.
  const continues = first.verify?.passed === false;
  const run = await o.execute(strong, { task, title: first.title ?? o.task, ...(left !== undefined ? { maxBudgetUsd: left } : {}), ...(built ? { after: [first.branch!], continues } : {}) });
  // The strong model never got to work (a usage limit, a crash): the first try is still the best there is.
  if (run.status === 'error' && !run.diff?.files) {
    if (run.branch) await decide(o.repo, run.id, false).catch(() => undefined);
    return first;
  }
  if (built && run.branch && first.startSha) {
    run.startSha = first.startSha;
    run.diff = await diffStat(o.repo, first.startSha, run.branch).catch(() => run.diff);
    await new RunStore(o.repo).save(run);
  }
  if (first.branch) await decide(o.repo, first.id, false).catch(() => undefined);
  return run;
}
