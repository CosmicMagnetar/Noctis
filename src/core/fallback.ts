import type { KaizenConfig } from './config.js';
import type { ApproveProviderSwitch } from './provider-switch.js';
import type { HarnessId, Profile, RunRecord } from './types.js';

/**
 * A lone run whose agent cannot work here (signed out, no billing, a model the account lacks, out of
 * usage) goes to the next agent the router picks, the way a plan's part does (failOver in
 * orchestrate.ts). An agent the person named is never swapped, and a run that already changed files
 * stops where it is, so its saved edits are not lost behind a second attempt.
 */
export interface Fallback {
  profile: Profile;
  available: Set<HarnessId>;
  config: Pick<KaizenConfig, 'fuel'>;
  /** The person chose the agent or model: its failure is the answer. */
  pinned?: boolean;
  signal?: AbortSignal;
  /** A problem known before starting, in words for the person. */
  blocked?(profile: Profile): Promise<string | undefined>;
  /** The router's pick among the agents that are left; throws when none fits. */
  next(left: Set<HarnessId>): Promise<Profile>;
  execute(profile: Profile): Promise<RunRecord>;
  approve?: ApproveProviderSwitch;
  onSwitch?(from: Profile, to: Profile, why: string | undefined, run: RunRecord | undefined): void | Promise<void>;
}

export function couldNotWork(run: RunRecord): boolean {
  return Boolean(run.accountUnavailable || run.providerUnavailable || run.limitHit) && run.status !== 'passed' && !run.diff?.files;
}

export async function runWithFallback(o: Fallback): Promise<RunRecord> {
  const left = new Set(o.available);
  let profile = o.profile;
  const mayMove = !o.pinned && o.config.fuel?.failover !== false;
  for (;;) {
    const why = mayMove ? await o.blocked?.(profile).catch(() => undefined) : undefined;
    const run = why ? undefined : await o.execute(profile);
    if (run && (!mayMove || o.signal?.aborted || !couldNotWork(run))) return run;
    left.delete(profile.harness);
    const to = await o.next(left).catch(() => undefined);
    const approved = to && (!o.approve || await o.approve({ from: { id: profile.harness, label: profile.harness }, to: { id: to.harness, label: to.harness }, signal: o.signal }));
    // Nobody to hand over to: the run that failed is the answer, or start it so the agent says why.
    if (!to || !approved) return run ?? o.execute(profile);
    await o.onSwitch?.(profile, to, why, run);
    profile = to;
  }
}
