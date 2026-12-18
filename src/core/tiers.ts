import { sizeOf } from './adapt.js';
import type { TaskKind } from './types.js';

/**
 * Difficulty by rules, never by a model call. A task starts on the cheapest tier that fits; a failed
 * verify moves it up one. Tiers map to at most three models, so the choice stays easy to read.
 */
export type Tier = 'light' | 'medium' | 'hard';
export const TIERS: Tier[] = ['light', 'medium', 'hard'];
export type TierModels = Record<Tier, string>;

const HARD = /\b(concurren\w+|race condition|deadlock|security|crypto\w*|migrat\w+|architect\w*|distributed|memory leak|performance|algorithm|parser|compiler|backwards? compat\w*)\b/i;

export function difficulty(task: string, kind: TaskKind): { tier: Tier; why: string } {
  if (kind === 'mechanical') return { tier: 'light', why: 'mechanical edit' };
  if (HARD.test(task)) return { tier: 'hard', why: `mentions ${task.match(HARD)![0].toLowerCase()}` };
  const { size, why } = sizeOf(task);
  if (size === 'large') return { tier: 'hard', why };
  if (kind === 'explain') return { tier: 'light', why: 'reading only' };
  // A bug is at least medium: finding the cause is most of the work.
  if (size === 'medium' || kind === 'debug' || kind === 'plan' || kind === 'review') return { tier: 'medium', why: kind === 'debug' ? 'a bug to find' : why };
  return { tier: 'light', why };
}

/** One tier up, or undefined at the top. Tiers that share a model with the current one are skipped: same model, same answer. */
export function escalate(from: Tier, models: TierModels): Tier | undefined {
  return TIERS.slice(TIERS.indexOf(from) + 1).find((t) => models[t] !== models[from]);
}

/** Every listed model must be free. Checked before any request when `freeOnly` is set. */
export function assertFree(models: TierModels): void {
  for (const t of TIERS) if (!/:free$/.test(models[t])) throw new Error(`Free-only mode: ${t} model "${models[t]}" is not a :free model, so no request was sent.`);
}
