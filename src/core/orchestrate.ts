import type { WorkerApproval } from '../adapters/types.js';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { metered, type Backend } from './chat.js';
import { cheapStart } from './climb.js';
import { runSpecTests, writeSpecTests, type SpecTests } from './spec-tests.js';
import { activityOf, type Activity } from './activity.js';
import type { ApproveProviderSwitch } from './provider-switch.js';
import { kaizenDir, loadConfig, type KaizenConfig } from './config.js';
import { startAskServer } from './ask.js';
import { registerPlan, replyForPerson, takeInbox, type SteerEvent, type SteerNote } from './steer.js';
import { applyPreparedMerge, currentBranch, diffStat, diffText, removeWorktree, snapshotWorktree, trialMerge } from './git.js';
import { ignoreInKaizen, logManager, type PartFeatures } from './log.js';
import { answerAgent, MCP_AGENTS, recover, translateAnswer, doneChecks, isExtra, type Subtask } from './manager.js';
import { pickJudge, reviewCode, reviewTask } from './check.js';
import { gateSpec, type Connectors } from './connectors.js';
import { draftsDir, dropDraft, listDrafts } from './drafts.js';
import { decide as decideRun, serializeDecision, stoppedProcess } from './review.js';
import { changedFiles, latestHandoff, planHandoff, writeHandoff } from './handoff.js';
import { budgetState, gauges, sumUsage, tokensOf, when } from './ledger.js';
import { route, type FuelMap } from './router.js';
import { routeOrForge } from './forge.js';
import { executeRun } from './run.js';
import { RunStore } from './store.js';
import { runVerify } from './verify.js';
import { assertTrusted } from './trust.js';
import { loadProfiles } from './profiles.js';
import { noteVerdict, updatePerson, type Size, type WorkMode } from './adapt.js';
import { loadLearner, noteRepo, type LearnChoice, type Learner } from './learn.js';
import type { HarnessId, KaizenEvent, Profile, RunRecord, RunStatus, Usage } from './types.js';
import { revParse } from './git.js';
import { exclusions } from './exclude.js';
import { discoverMcp, discoverSkills, hasSkillFolder, shareableMcp, skillsForPart, type FoundMcp, type FoundSkill } from '../skills/discover.js';
import type { McpSpec } from '../adapters/types.js';
import { fillGap, type GapResult, type GapStatus } from '../skills/gaps.js';
import { nodeInfo, runOnNode } from '../node/client.js';
import { localResources, placePart } from '../node/pool.js';
import { offloadHint, parallelLimit, startGuard } from './guard.js';
import { loadDevice } from '../node/abilities.js';
import { deviceSpec } from '../daemon/device.js';
import type { LinkedNode } from '../node/protocol.js';

/**
 * Runs a manager plan. Every part whose dependencies passed starts at once (up to
 * `manager.parallel`) unless it shares files with a running part; each runs in its own worktree
 * with Noctis's own verify, and a part that builds on others starts from their branches.
 * A failed part goes back to the manager, which retries it with a better prompt or another agent,
 * adds missing work first, or gives up. A plan-wide budget stops new work when it runs out.
 * When the passed parts would conflict, one more part combines them. Nothing is merged until the
 * person keeps the plan, and then all of it merges or none of it does.
 */

export type SubtaskStatus = 'pending' | 'running' | 'skipped' | RunStatus;

export interface Attempt {
  runId?: string;
  harness?: HarnessId;
  /** The model it was told to use; absent for the agent's own default. */
  model?: string;
  status: SubtaskStatus;
  note?: string;
  /** The agent stopped at its usage limit: this attempt does not count against retries. */
  limit?: boolean;
  /** Paused because memory ran low: it does not count against retries either. */
  paused?: boolean;
  costUsd?: number;
  tokens?: number;
  /** Noctis's own verify passed (absent when it did not run). */
  verified?: boolean;
  ms?: number;
  /** The review turned it down. A retry deletes the branch; the commit stays readable in the repo for a while. */
  rejected?: { reason: string; by?: string; commit?: string };
}

/** Cost, tokens, verify and time of one run, for the attempt record. */
function measure(run: RunRecord | undefined): Pick<Attempt, 'costUsd' | 'tokens' | 'verified' | 'ms'> {
  if (!run) return {};
  const u = run.usage;
  const tokens = tokensOf(u);
  const ms = run.endedAt ? Date.parse(run.endedAt) - Date.parse(run.startedAt) : undefined;
  return {
    ...(u?.costUsd !== undefined ? { costUsd: u.costUsd } : {}),
    ...(tokens ? { tokens } : {}),
    ...(run.verify ? { verified: run.verify.passed } : {}),
    ...(ms !== undefined && ms >= 0 ? { ms } : {}),
  };
}

export function partFeatures(s: PlannedSubtask): PartFeatures {
  return { taskKind: s.kind, promptChars: s.prompt.length, files: s.files?.length ?? 0, dependsOn: s.dependsOn?.length ?? 0, skills: s.skills?.length ?? 0, node: Boolean(s.node), combine: Boolean(s.combine) };
}

export interface PlannedSubtask extends Subtask {
  status: SubtaskStatus;
  runId?: string;
  profile?: Profile;
  branch?: string;
  summary?: string;
  diff?: RunRecord['diff'];
  note?: string;
  attempts?: Attempt[];
  /** The part Noctis adds to merge conflicting parts; `base` lists the branches it combines. */
  combine?: boolean;
  base?: string[];
  /** The review part whose high-severity findings this part fixes. */
  fixes?: string;
  /** After a failover: the stopped run's branch, which the next agent starts from. */
  resumeFrom?: string;
  /** Attempts from before the plan was resumed: history only, they do not count against retries. */
  earlier?: Attempt[];
  /** The run whose branch resumeFrom names; dropped once the new run has its own copy. */
  resumeRun?: string;
  /** After a failover: what the next agent is told about the one that stopped. */
  carry?: string;
  /** The commit this part's work began from. Attempts that build on an earlier one keep it, so a review sees all of it. */
  baseSha?: string;
  /** A task job's review result. */
  check?: RunRecord['check'];
  /** A task job's scratch folder. */
  workspace?: string;
  /** Every agent that could do this part was out of usage: it can run again at `waitUntil` (when known). */
  waiting?: boolean;
  waitUntil?: number;
}

export interface PlanRecord {
  id: string;
  request: string;
  text: string;
  subtasks: PlannedSubtask[];
  startedAt: string;
  endedAt?: string;
  status: 'running' | 'done' | 'kept' | 'dropped';
  /** Everything the plan used: its workers, and Kai's planning, answers and reviews. */
  usage?: Usage;
  /** Kai's share of `usage`. */
  managerUsage?: Usage;
  /** Some work came with tokens but no price (Codex), so `usage.costUsd` leaves it out. */
  unpriced?: true;
  limitUsd?: number;
  /** manager.tokenBudget when the plan ran: tokens (input + output) it may use. */
  limitTokens?: number;
  /** Why the plan stopped early, if it did. */
  stopped?: string;
  /** Drafts this plan left waiting for the person's approval when it finished. */
  drafts?: number;
  /** Some part stopped because every agent was out of usage; `waitUntil` is the earliest reset, when known. */
  waiting?: boolean;
  waitUntil?: number;
  /** The shape Noctis took for it (core/adapt.ts), so keep or drop can teach it. */
  adapt?: { mode: WorkMode; size: Size };
  /** When the person resumed it, oldest first. */
  resumedAt?: string[];
}

export type OrchestraEvent =
  | { type: 'plan'; plan: PlanRecord }
  | { type: 'subtask'; id: string; status: SubtaskStatus; label?: string; runId?: string }
  | { type: 'added'; subtask: PlannedSubtask }
  | { type: 'run-event'; id: string; event: KaizenEvent; activity?: Activity }
  | { type: 'agent-ask'; id: string; question: string }
  | { type: 'agent-answer'; id: string; question: string; answer: string; by: 'manager' | 'person' }
  | { type: 'recover'; id: string; action: 'retry' | 'add' | 'give_up' | 'failover' | 'placed' | 'stopped' | 'pressure'; note: string }
  | { type: 'conflict'; files: string[]; branch: string }
  | { type: 'forged'; id: string; agent: string; role: string; engine: string }
  | { type: 'budget'; spentUsd: number; limitUsd: number }
  /** The plan's token budget: `warn` at 80%, `out` at 100% (no new part starts). */
  | { type: 'plan-usage'; used: number; limit: number }
  | { type: 'tokens'; level: 'warn' | 'out'; used: number; limit: number }
  | SteerEvent
  | { type: 'skill'; id: string; agent: HarnessId; need: string; status: GapStatus; note: string; source?: string }
  | { type: 'done'; plan: PlanRecord; report: string };

export interface Orchestrate {
  repo: string;
  request: string;
  text: string;
  subtasks: Subtask[];
  /** Carry on a finished plan that did not fully pass: passed parts stay, the rest run again (resumePlan). */
  resume?: PlanRecord;
  config: KaizenConfig;
  available: Set<HarnessId>;
  brain: Backend;
  /** What making this plan already used, before it started. */
  planning?: Usage;
  /** A quick model to turn the person's answers into instructions; optional. */
  fast?: Backend;
  memory: string;
  /** summarizeCapabilities() output, for re-planning. */
  capabilities?: string;
  /** Ask the person; resolve undefined if no one answers. Without it the manager always decides. */
  askPerson?: (question: string, subtaskId: string) => Promise<string | undefined>;
  approveProviderSwitch?: ApproveProviderSwitch;
  approveWorker?: (request: WorkerApproval & { runId: string; planId: string; subtaskId: string; title: string; harness: HarnessId }) => Promise<boolean>;
  onEvent?: (e: OrchestraEvent) => void;
  signal?: AbortSignal;
  /** Linked nodes parts may be sent to. */
  nodes?: LinkedNode[];
  /** Each agent's fuel; read from the ledger when not given. */
  fuel?: FuelMap;
  /** Connectors parts may use, each behind the gate. */
  connectors?: Connectors;
  /** Reviews task jobs; ideally another vendor than the workers. Defaults to `brain`. */
  judge?: Backend;
  /** The learning router; loaded from the global index when not given, off when null. */
  learner?: Learner | null;
  /** Home folder holding the agents' skill folders, for installing missing skills (default: the real home). */
  home?: string;
}

const plansDir = (repo: string) => join(kaizenDir(repo), 'plans');
const saving = new Map<string, Promise<unknown>>();

export async function savePlan(repo: string, plan: PlanRecord): Promise<void> {
  if (!existsSync(plansDir(repo))) {
    await mkdir(plansDir(repo), { recursive: true });
    await ignoreInKaizen(repo, 'plans/'); // scratch, like runs
  }
  const file = join(plansDir(repo), `${plan.id}.json`);
  // Parallel parts finish at the same time: queue the writes so the newest state lands last.
  const body = JSON.stringify(plan, null, 2);
  const next = (saving.get(file) ?? Promise.resolve()).then(async () => {
    await writeFile(file + '.tmp', body);
    await rename(file + '.tmp', file);
  });
  saving.set(file, next.catch(() => undefined));
  await next;
}

export async function getPlan(repo: string, id: string): Promise<PlanRecord | undefined> {
  const file = join(plansDir(repo), `${id}.json`);
  return existsSync(file) ? (JSON.parse(await readFile(file, 'utf8')) as PlanRecord) : undefined;
}

/** A finished plan with parts that did not pass and no keep or drop yet: one "resume" can carry it on. */
export const resumable = (p: PlanRecord) => p.status === 'done' && p.subtasks.some((s) => !s.combine && s.status !== 'passed');

/**
 * A plan can be carried on when it finished with parts that did not pass, or when it still says
 * "running" on disk but no Noctis is running it (it was closed mid-plan). Only a caller that knows
 * which plans are live (`isLive`) can tell the second case; without it a running plan is left alone.
 */
export function canResume(p: PlanRecord, isLive?: (planId: string) => boolean): boolean {
  return resumable(p) || (p.status === 'running' && isLive !== undefined && !isLive(p.id));
}

/**
 * The same plan, ready to run again: parts that passed keep their branches and are not run again;
 * the rest go back to pending with a fresh retry budget. A failed part whose branch still exists
 * resumes from its own work rather than starting over. Combining parts are dropped; a new one is
 * added if the parts still conflict.
 */
async function resumed(repo: string, p: PlanRecord): Promise<PlanRecord> {
  const subtasks: PlannedSubtask[] = [];
  const store = new RunStore(repo);
  for (const s of p.subtasks.filter((x) => !x.combine)) {
    if (s.status === 'passed') { subtasks.push(s); continue; }
    const interrupted = s.status === 'running' && s.runId ? await store.get(s.runId) : undefined;
    const checkpoint = interrupted?.planId === p.id && interrupted?.subtaskId === s.id ? interrupted : undefined;
    let snapshot: string | undefined;
    if (!s.node && checkpoint?.status === 'running' && checkpoint.branch && stoppedProcess(checkpoint.ownerPid)
      && resolve(checkpoint.cwd) === resolve(repo, '.kaizen', 'worktrees', checkpoint.id)
      && existsSync(join(checkpoint.cwd, '.git'))) {
      snapshot = await snapshotWorktree(checkpoint.cwd, checkpoint.branch);
    }
    const branch = snapshot ?? checkpoint?.branch ?? s.resumeFrom ?? s.branch;
    const runId = checkpoint?.branch ? checkpoint.id : s.resumeRun ?? s.runId;
    const baseSha = s.baseSha ?? checkpoint?.startSha;
    const diff = branch && baseSha && !s.node
      ? await diffStat(repo, baseSha, branch).catch(() => undefined)
      : s.diff;
    const kept = branch && !s.node && (diff?.files ?? 0) > 0
      && await revParse(repo, branch).then(() => true, () => false);
    const { note, waiting, waitUntil, runId: _, branch: _branch, resumeFrom, resumeRun, carry, ...rest } = s;
    subtasks.push({
      ...rest,
      status: 'pending',
      earlier: [...(s.earlier ?? []), ...(s.attempts ?? [])],
      attempts: [],
      ...(kept ? { baseSha, resumeFrom: branch, resumeRun: runId, carry: `An earlier try at this part is already committed in this checkout but did not pass${note ? `: ${note.slice(0, 500)}` : '.'} Keep what is right, fix what is wrong and finish the task.` } : {}),
    });
  }
  const { endedAt, stopped, waiting, waitUntil, ...rest } = p;
  return { ...rest, subtasks, status: 'running', resumedAt: [...(p.resumedAt ?? []), new Date().toISOString()] };
}

export async function latestPlan(repo: string, pred: (p: PlanRecord) => boolean = () => true): Promise<PlanRecord | undefined> {
  if (!existsSync(plansDir(repo))) return undefined;
  for (const f of (await readdir(plansDir(repo))).filter((f) => f.endsWith('.json')).sort().reverse()) {
    const p = await getPlan(repo, f.slice(0, -5));
    if (p && pred(p)) return p;
  }
  return undefined;
}

const norm = (f: string) => f.replace(/^\.\//, '').replace(/\/+$/, '');

/** Two parts overlap when they name the same file, or one names a folder holding the other's file. */
export function filesOverlap(a: string[] = [], b: string[] = []): boolean {
  return a.some((x) => b.some((y) => {
    const [p, q] = [norm(x), norm(y)];
    return p === q || p.startsWith(q + '/') || q.startsWith(p + '/');
  }));
}

/** What an agent sees besides its own prompt: just enough to fit in, not the whole chat. */
export function subtaskPrompt(st: Subtask, plan: Pick<PlanRecord, 'request' | 'text' | 'subtasks'>, memory: string, handoff = ''): string {
  const others = plan.subtasks.filter((o) => o.id !== st.id && !(o as PlannedSubtask).combine);
  const deps = plan.subtasks.filter((o) => st.dependsOn?.includes(o.id));
  const lines = [st.prompt, '', "Context from Noctis's manager:", `- The person asked: ${plan.request.slice(0, 600)}`];
  if (others.length) {
    lines.push(`- This is one part of a plan (${plan.text.slice(0, 200)}). Other agents handle: ${others.map((o) => `${o.title}${o.files?.length ? ` [${o.files.join(', ')}]` : ''}`).join('; ')}. Do not change their files.`);
  }
  for (const d of deps as PlannedSubtask[]) if (d.summary) lines.push(`- Earlier part "${d.title}" is already in this checkout. Its handoff: ${d.summary.slice(0, 600)}`);
  const carry = (st as PlannedSubtask).carry;
  if (carry) lines.push(`- ${carry}`);
  if (st.files?.length) lines.push(`- Focus on: ${st.files.join(', ')}`);
  if (memory) lines.push(`- Project notes: ${memory.replace(/\s+/g, ' ').slice(0, 800)}`);
  // The last plan's handoff (.kaizen/handoffs/latest.md): what was done and left before this plan.
  if (handoff) lines.push(`- Last handoff in this repo (earlier work, for context; this part's task comes first): ${handoff.replace(/\s+/g, ' ').slice(0, 800)}`);
  const done = doneChecks(st);
  lines.push('', 'Done when (a reviewer from another company checks each one against your work, so meet every one and say how in your handoff):', ...done.map((c) => `- [ ] ${c}`));
  if (done.some(isExtra)) lines.push('Items marked "Extra: " are suggestions. If one cannot be done here (a blocked site, a missing tool), skip it, say so in your handoff, and leave no test that fails because of it.');
  return lines.join('\n');
}

/** A finding labelled high or critical: "**High**: …", "[P0] …", "… (critical)", "Severity: high". */
const LABEL = /^(\*\*|\[|\(|`)?\s*(critical|high|blocker|P[01])\b(?!-)/i;
const INLINE = /[[(]\s*(critical|high|P[01])\s*[\])]|severity\s*[:=-]?\s*\**\s*(critical|high)\b/i;
const SEVERE_HEADING = /\b(critical|high|blockers?|P[01])\b/i;

/**
 * The findings a review marks high or critical, one per line. A review part that "passes" while
 * reporting these has not finished the job: someone has to fix them.
 */
export function seriousFindings(summary: string | undefined): string[] {
  if (!summary) return [];
  const out: string[] = [];
  let section = false;
  for (const raw of summary.split('\n')) {
    const l = raw.trim();
    if (!l) continue;
    const heading = /^(#{1,6}\s|\*\*[^*]+\*\*:?\s*$|[A-Z][\w /()-]{0,40}:\s*$)/.test(l);
    if (heading) {
      section = SEVERE_HEADING.test(l) && !/\b(no|none|0)\b/i.test(l) && !/\b(medium|low)\b/i.test(l);
      continue;
    }
    const item = /^([-*•]|\d+[.)])\s+/.test(l);
    const body = l.replace(/^([-*•]|\d+[.)])\s+/, '');
    if (/^(none|no (high|critical)|n\/a)\b/i.test(body)) continue;
    if ((item && section) || LABEL.test(body) || INLINE.test(body)) out.push(body);
  }
  return out;
}

export function fixPrompt(review: PlannedSubtask, findings: string[]): string {
  return [
    `A review ("${review.title}") found these high-severity problems in the work this checkout holds:`,
    ...findings.map((f) => `- ${f.slice(0, 400)}`),
    'Fix each one at its root, add or update tests that would have caught it, and run them. Change nothing unrelated.',
    'If a finding is wrong, say why in your handoff instead of changing the code.',
  ].join('\n');
}

export function combinePrompt(parts: PlannedSubtask[], files: string[]): string {
  return [
    'Several parts of one plan were done in parallel and their changes are now merged into this checkout, but git found conflicts.',
    `Resolve every git conflict marker (<<<<<<<, =======, >>>>>>>)${files.length ? ` in: ${files.join(', ')}` : ''}, keeping the intent of every part:`,
    ...parts.map((p) => `- ${p.title}: ${(p.summary ?? p.prompt).split('\n')[0]!.slice(0, 300)}`),
    'Change nothing else. Make sure no conflict markers remain anywhere.',
  ].join('\n');
}

const money = (n?: number) => (n === undefined ? '' : n === 0 ? '$0' : n < 0.01 ? '<$0.01' : `$${n.toFixed(2)}`);

/**
 * The first line of Kai's report: the outcome, not the plan it proposed. When a part failed and took
 * the parts that needed it down with it, say which one and why, so the person knows where it broke.
 */
export function planHeadline(plan: PlanRecord): string {
  const parts = plan.subtasks.filter((s) => !s.combine);
  const ok = parts.filter((s) => s.status === 'passed').length;
  if (parts.length && ok === parts.length) return parts.length === 1 ? 'Done: the part passed. Keep or drop it?' : `Done: all ${parts.length} parts passed. Keep or drop them?`;
  if (plan.waiting) return 'Paused: every agent that can do the rest is out of usage.';
  if (plan.stopped) return `Stopped: ${plan.stopped}`;
  const broke = parts.find((s) => (s.status === 'failed' || s.status === 'error') && parts.some((x) => x.status === 'skipped' && x.dependsOn?.includes(s.id))) ?? parts.find((s) => s.status === 'failed' || s.status === 'error');
  if (!broke) return `${ok} of ${parts.length} parts passed.`;
  const skipped = parts.filter((s) => s.status === 'skipped').length;
  const tries = broke.attempts?.length ?? 1;
  return `The plan failed at "${broke.title}"${tries > 1 ? ` after ${tries} tries` : ''}: ${(broke.note ?? (broke.check && !broke.check.passed ? broke.check.reason : 'it did not pass its checks')).split('\n')[0]!.slice(0, 240)}${skipped ? ` ${skipped} part${skipped > 1 ? 's' : ''} that needed it did not run.` : ''}${ok ? ` ${ok} part${ok > 1 ? 's' : ''} passed and can still be kept.` : ''}`;
}

/** The branch and size of what an unaccepted run changed, when it changed anything: "resume" builds on it. */
const leftWork = (run: RunRecord): Pick<PlannedSubtask, 'branch' | 'diff'> => (run.branch && (run.diff?.files ?? 0) > 0 ? { branch: run.branch, diff: run.diff } : {});

export function planReport(plan: PlanRecord): string {
  const parts = plan.subtasks.filter((s) => !s.combine);
  const combine = plan.subtasks.find((s) => s.combine);
  const ok = parts.filter((s) => s.status === 'passed').length;
  const mark: Record<string, string> = { passed: '✓', failed: '✗', error: '!', skipped: '–', kept: '♥', dropped: '–', running: '…', pending: '·' };
  const reviewed = parts.filter((s) => s.status === 'passed' && s.check && (s.job === 'task' || s.job === 'device')).length;
  const lines = [`${ok} of ${parts.length} part${parts.length > 1 ? 's' : ''} ${reviewed === ok && ok ? 'checked by review' : reviewed ? `done (${ok - reviewed} verified by tests, ${reviewed} checked by review)` : 'verified'}.`];
  for (const s of plan.subtasks) {
    const what = s.status === 'passed' ? (s.diff ? `+${s.diff.insertions}/-${s.diff.deletions}${s.check ? ` · ${s.check.checks?.length ?? ''} checks met${s.check.by ? ` (${s.check.by})` : ''}`.replace('  ', ' ') : ''}` : s.check ? 'checked by review' : 'done') : s.status === 'failed' ? (s.check ? `review: ${s.check.reason}` : 'verify failed') : s.status === 'skipped' ? (s.note ?? 'skipped') : s.status === 'error' ? (s.note ?? 'agent stopped') : s.status;
    lines.push(`${mark[s.status] ?? '·'} ${s.title} · ${s.profile?.harness ?? '?'}${s.node ? `@${s.node}` : ''} · ${what}${s.runId ? ` · ${s.runId}` : ''}`);
    if (s.branch && (s.status === 'failed' || s.status === 'error')) lines.push(`    Its work is kept on ${s.branch}: "resume" builds on it, /drop deletes it.`);
    if (s.summary && s.status === 'passed') lines.push(`    ${s.summary.split('\n')[0]!.slice(0, 200)}`);
  }
  if (plan.usage?.costUsd !== undefined || plan.usage?.inputTokens) {
    const tok = tokensOf(plan.usage);
    // Work without a price is not free: no dollar figure at all when nothing had one.
    const noPrice = Boolean(plan.unpriced && !plan.usage.costUsd);
    const dollars = noPrice && !plan.limitUsd ? '' : `${money(plan.usage.costUsd) || '$0'}${plan.limitUsd ? ` of ${money(plan.limitUsd)}` : ''}`;
    const tokens = tok || plan.limitTokens ? `${tok.toLocaleString('en-US')}${plan.limitTokens ? ` of ${plan.limitTokens.toLocaleString('en-US')}` : ''} tokens` : '';
    const kai = plan.managerUsage && tokensOf(plan.managerUsage)
      ? `, of which ${[money(plan.managerUsage.costUsd), `${tokensOf(plan.managerUsage).toLocaleString('en-US')} tokens`].filter(Boolean).join(' · ')} went to planning and reviews` : '';
    lines.push(`Spent ${[dollars, tokens].filter(Boolean).join(' · ')}${kai}.${noPrice ? ' No price was reported.' : plan.unpriced ? ' Some of this work reported no price, so the dollar total leaves it out.' : ''}`);
  }
  if (plan.stopped) lines.push(`Stopped early: ${plan.stopped}`);
  if (plan.waiting) lines.push(`Out of usage: ${plan.waitUntil ? `try again after ${when(plan.waitUntil)}, when the first agent resets` : 'try again when an agent\'s usage resets (noctis usage)'}.`);
  if (combine?.status === 'passed') lines.push('The parts conflicted, so one more part combined them; keeping merges that.');
  if (plan.drafts) lines.push(`${plan.drafts} draft${plan.drafts > 1 ? 's' : ''} wait for your approval; nothing was sent. Review them in Drafts, or: noctis drafts`);
  if (ok > reviewed) lines.push(`/keep to merge the verified parts, /drop to discard them.`);
  else if (ok) lines.push('Outputs are in each part\'s scratch folder (noctis show <run>).');
  return lines.join('\n');
}

/** Why a run was not accepted, in one paragraph: the test output, the review, or the agent's own words. */
function failureReason(run: RunRecord): string {
  if (run.limitHit) return `the agent stopped at its usage limit (${run.limitHit.text}).`;
  if (run.unfinished) return `the agent's handoff lists work still to do: ${(run.summary ?? '').slice(-700)}`;
  if (run.blocked) return `the agent says it could not make the change: ${run.blocked}`;
  if (run.verify && !run.verify.passed) return `\`${run.verify.command}\` failed (exit ${run.verify.exitCode}): ${run.verify.tail.slice(-700)}`;
  if (run.check && !run.check.passed) return `the reviewer rejected it: ${run.check.reason}${run.check.checks?.some((c) => !c.met) ? ` Checks not met: ${run.check.checks.filter((c) => !c.met).map((c) => c.check).join('; ')}` : ''}`;
  return 'it did not pass.';
}

function failureText(s: PlannedSubtask, run: RunRecord | undefined, tail: string[]): string {
  return [
    `Part "${s.title}" (${s.profile?.harness ?? '?'}, attempt ${s.attempts?.length ?? 1}) ${run?.status === 'failed' ? `finished, but ${failureReason(run)}` : 'stopped before finishing'}`,
    `Its prompt was:\n${s.prompt}`,
    run?.summary ? `Agent's handoff:\n${run.summary.slice(0, 1500)}` : '',
    run?.verify && !run.verify.passed ? `Verify \`${run.verify.command}\` output (end):\n${run.verify.tail.slice(-2500)}` : '',
    run?.check && !run.check.passed ? `A reviewer from another vendor checked the result against the part's done checks and found: ${run.check.reason}${run.check.checks?.some((c) => !c.met) ? `\nChecks not met:\n${run.check.checks.filter((c) => !c.met).map((c) => `- ${c.check}${c.why ? ` (${c.why})` : ''}`).join('\n')}` : ''}` : '',
    tail.length ? `Last agent events:\n${tail.join('\n')}` : '',
  ].filter(Boolean).join('\n\n');
}

export async function orchestrate(o: Orchestrate): Promise<PlanRecord> {
  const m = o.config.manager ?? {};
  const retries = Math.max(0, Math.min(m.retries ?? 2, 5));
  const limit = parallelLimit(m.parallel);
  const log = m.log !== false;
  await assertTrusted(o.repo); // before any part starts, so the person sees one clear message
  const failover = o.config.fuel?.failover !== false;
  const handoffOn = o.config.handoff !== false;
  // Read before this plan writes its own, so its parts see the work that came before.
  const lastHandoff = handoffOn ? await latestHandoff(o.repo).catch(() => '') : '';
  const agentProfiles = await loadProfiles(o.config);
  const fuel: FuelMap = o.fuel ?? new Map((await gauges([...o.available], { lowPct: o.config.fuel?.lowPct }).catch(() => [])).map((g) => [g.harness, g]));
  // For the router's training rows: who could do the work at the start, and which parts the manager assigned by name.
  const candidates = [...o.available].map((h) => ({ harness: h, ...(fuel.get(h) ? { fuel: fuel.get(h)!.state } : {}) }));
  const named = new Set(o.subtasks.filter((s) => s.harness).map((s) => s.id));
  const learner = o.learner === undefined ? await loadLearner(o.config).catch(() => undefined) : o.learner ?? undefined;
  const learned = new Map<string, LearnChoice>();
  const plan: PlanRecord = o.resume ? await resumed(o.repo, o.resume) : {
    id: `plan-${RunStore.newId()}`,
    request: o.request,
    text: o.text,
    subtasks: o.subtasks.map((s) => ({ ...s, status: 'pending', attempts: [] })),
    startedAt: new Date().toISOString(),
    status: 'running',
    usage: { costUsd: 0, inputTokens: 0, outputTokens: 0 },
    ...(m.maxPlanUsd ? { limitUsd: m.maxPlanUsd } : {}),
  };
  // The budget in the config now, also for a resumed plan (the person may have raised it to carry on).
  const budget = Number(m.tokenBudget);
  if (Number.isFinite(budget) && budget > 0) plan.limitTokens = Math.floor(budget);
  else delete plan.limitTokens;
  const emit = (e: OrchestraEvent) => o.onEvent?.(e);
  const byId = () => new Map(plan.subtasks.map((s) => [s.id, s]));
  await savePlan(o.repo, plan);
  emit({ type: 'plan', plan });

  // ---- the person steering parts from the office ----
  const controllers = new Map<string, AbortController>();
  const stoppedByPerson = new Set<string>();
  const steer = { id: plan.id, inbox: new Map<string, SteerNote[]>(), emit: (e: SteerEvent) => emit(e) };
  const unregister = registerPlan({
    ...steer,
    part: (id) => {
      const s = byId().get(id);
      return s && { id: s.id, title: s.title, status: s.status, runId: s.runId, harness: s.profile?.harness ?? s.harness, node: s.node, note: s.note, summary: s.summary };
    },
    interrupt: (id) => {
      const c = controllers.get(id);
      if (!c) return false;
      stoppedByPerson.add(id);
      c.abort();
      return true;
    },
  });

  // ---- the machine: memory pressure and the stop switch (guard.ts) ----
  const pausedForMemory = new Set<string>();
  const offload = offloadHint(plan.subtasks.filter((s) => !s.combine && (s.status === 'pending' || s.status === 'running')).length, limit, o.nodes?.length ?? 0);
  if (offload) emit({ type: 'recover', id: '', action: 'pressure', note: offload });
  const guard = startGuard({
    onStop: () => {
      plan.stopped ??= 'stopped with noctis stop';
      emit({ type: 'recover', id: '', action: 'stopped', note: 'Stop asked for: every running part is stopping now.' });
      for (const c of controllers.values()) c.abort();
    },
    onPressure: (p, freeGb) => p !== 'ok' && emit({ type: 'recover', id: '', action: 'pressure', note: `Memory is ${p} (${freeGb} GB free): ${p === 'tight' ? 'no new part starts until there is room' : 'pausing the newest part'}.${o.nodes?.length ? ' Linked machines take the next parts.' : ' To run more at once, link another computer over Wi-Fi or a cable (noctis link) or a hosted server (deploy/README.md).'}` }),
    onCritical: () => {
      // Pause the newest part on this machine, never the last one: it goes back in the queue.
      // Parts already pausing are on their way out: count and pick among the rest.
      const here = [...controllers.keys()].filter((id) => !byId().get(id)?.node && !pausedForMemory.has(id));
      const newest = here.at(-1);
      if (here.length > 1 && newest) {
        pausedForMemory.add(newest);
        controllers.get(newest)?.abort();
      }
    },
  });

  // ---- agents' questions ----
  // What Kai knows when a worker asks: the request, the parts, and the check every part must pass.
  const planContext = () => [
    `The person asked: ${o.request.slice(0, 800)}`,
    `Plan: ${plan.text}`,
    ...plan.subtasks.map((s) => `- ${s.id}: ${s.title}${s.harness ? ` (${s.harness})` : ''}`),
    o.config.verify ? `Noctis runs \`${o.config.verify}\` in each part's checkout; a part whose run fails does not pass, whoever owns the failing file, so never tell an agent to leave the check broken.` : '',
  ].filter(Boolean).join('\n');
  const ask = await startAskServer(async (question, subtaskId) => {
    // The agent answering a question the person sent it from the office: pass it on, no manager call.
    const reply = replyForPerson(question);
    if (reply) {
      emit({ type: 'steer', id: subtaskId, action: 'reply', text: reply });
      return ['Passed on to the person. Carry on.', takeInbox(steer, subtaskId)].filter(Boolean).join('\n\n');
    }
    const waiting = takeInbox(steer, subtaskId);
    const withInbox = (a: string) => (waiting ? `${a}\n\n${waiting}` : a);
    const st = byId().get(subtaskId);
    const context = `${planContext()}\nAsking agent works on: ${st ? `${st.title}: ${st.prompt}` : 'unknown subtask'}`;
    const a = await answerAgent(question, context, o.memory, o.brain, o.signal);
    void logManager(o.repo, { kind: 'agent-answer', question: `${context}\n\nAgent's question: ${question}`, raw: JSON.stringify(a), escalated: 'escalate' in a, model: o.brain.label, planId: plan.id }, log);
    if ('answer' in a) {
      emit({ type: 'agent-answer', id: subtaskId, question, answer: a.answer, by: 'manager' });
      return withInbox(a.answer);
    }
    emit({ type: 'agent-ask', id: subtaskId, question: a.escalate });
    const said = o.askPerson ? await o.askPerson(a.escalate, subtaskId) : undefined;
    if (!said?.trim()) {
      const fallback = 'The person is not available. Make the most conservative reasonable choice, keep it easy to change, and state it in your handoff.';
      emit({ type: 'agent-answer', id: subtaskId, question, answer: fallback, by: 'manager' });
      return withInbox(fallback);
    }
    const answer = await translateAnswer(a.escalate, said, o.fast, o.signal);
    emit({ type: 'agent-answer', id: subtaskId, question, answer, by: 'person' });
    return withInbox(answer);
  }, (subtaskId) => takeInbox(steer, subtaskId));

  // ---- budget ----
  const spent = () => plan.usage?.costUsd ?? 0;
  const overDollars = () => Boolean(plan.limitUsd && spent() >= plan.limitUsd);
  // Tokens as the fuel ledger counts them. Running parts finish; only new parts are held back.
  const usedTokens = () => tokensOf(plan.usage);
  const overTokens = () => budgetState(usedTokens(), plan.limitTokens) === 'out';
  const overBudget = () => overDollars() || overTokens();
  let tokenLevel = budgetState(usedTokens(), plan.limitTokens);
  const tokenNote = () => `the token budget of ${plan.limitTokens!.toLocaleString('en-US')} is used up (${usedTokens().toLocaleString('en-US')} used): no new part starts, running parts finish. Raise manager.tokenBudget in .kaizen/config.json and /resume to carry on.`;
  const checkTokens = () => {
    const level = budgetState(usedTokens(), plan.limitTokens);
    if (level === tokenLevel || level === 'ok') return;
    tokenLevel = level;
    if (level === 'out') plan.stopped ??= tokenNote();
    emit({ type: 'tokens', level, used: usedTokens(), limit: plan.limitTokens! });
  };
  if (tokenLevel !== 'ok') {
    // A resumed plan that had already used most of its budget says so before anything starts.
    if (tokenLevel === 'out') plan.stopped ??= tokenNote();
    emit({ type: 'tokens', level: tokenLevel, used: usedTokens(), limit: plan.limitTokens! });
  }
  let dollarsOut = false;
  const charge = (u?: Usage) => {
    if (!u || !plan.usage) return;
    plan.usage = sumUsage(plan.usage, u);
    if (u.costUsd === undefined && tokensOf(u)) plan.unpriced = true;
    if (plan.limitTokens) emit({ type: 'plan-usage', used: usedTokens(), limit: plan.limitTokens });
    checkTokens();
    if (overDollars() && !dollarsOut) {
      dollarsOut = true;
      plan.stopped ??= `the plan budget of ${money(plan.limitUsd)} is used up (${money(spent())} spent)`;
      emit({ type: 'budget', spentUsd: spent(), limitUsd: plan.limitUsd! });
      for (const c of controllers.values()) c.abort();
    }
  };

  // Kai's own calls count too: planning, answering agents, re-planning and reviews.
  const chargeKai = (u: Usage) => {
    plan.managerUsage = sumUsage(plan.managerUsage, u);
    charge(u);
  };
  if (o.planning) chargeKai(o.planning);
  const brain = metered(o.brain, chargeKai);
  o = { ...o, brain, ...(o.judge ? { judge: o.judge === o.brain ? brain : metered(o.judge, chargeKai) } : {}), ...(o.fast ? { fast: metered(o.fast, chargeKai) } : {}) };

  const update = async (s: PlannedSubtask, status: SubtaskStatus, extra: Partial<PlannedSubtask> = {}) => {
    Object.assign(s, extra, { status });
    emit({ type: 'subtask', id: s.id, status, runId: s.runId, label: s.profile ? `${s.kind} via ${s.profile.harness}${s.profile.model ? ` · ${s.profile.model}` : ''}` : undefined });
    await savePlan(o.repo, plan);
  };

  const specs = new Map<string, Promise<SpecTests | undefined>>();
  const recoveryNotes = new Map<string, string>();
  /** After a failed attempt: retry with a revised prompt, add missing work first, or give up. */
  const recoverFrom = async (s: PlannedSubtask, run: RunRecord | undefined, tail: string[]) => {
    const tries = s.attempts?.filter((a) => !a.limit && !a.paused).length ?? 1;
    if (tries > retries || overBudget() || o.signal?.aborted || s.combine) return false;
    const failure = failureText(s, run, tail);
    let r: Awaited<ReturnType<typeof recover>>;
    try {
      r = await recover(failure, [...o.available], o.capabilities ?? '', plan.subtasks.map((x) => x.id), o.brain, o.signal);
    } catch (err) {
      // Kai's own model did not answer (often the same limit the worker hit). A retry is still owed:
      // run the part again with the failure attached rather than end the plan here.
      // Not after a usage limit: the same exhausted agent would only stop again.
      if (o.signal?.aborted || run?.limitHit) return false;
      r = { action: 'retry', prompt: s.prompt, note: `Kai could not re-plan (${(err as Error).message.slice(0, 80)}), so the part runs again with what went wrong attached.`, raw: '' };
    }
    void logManager(o.repo, { kind: 'recover', failure, raw: r.raw, action: r.action, model: o.brain.label, planId: plan.id }, log);
    emit({ type: 'recover', id: s.id, action: r.action, note: r.note });
    // A failed attempt that changed files is worth building on: the retry starts from its branch and
    // finishes it, instead of throwing the work away and starting over.
    const resume = r.action !== 'give_up' && run?.status === 'failed' && run.branch && (run.diff?.files ?? 0) > 0 && !s.node;
    if (resume) {
      s.resumeFrom = run!.branch;
      s.resumeRun = run!.id;
      s.carry = `An earlier attempt at this part is already committed in this checkout but was not accepted. What went wrong: ${failureReason(run!).slice(0, 900)} Keep what is right, fix what is wrong and finish the task.`;
    } else if (r.action === 'give_up' && run && leftWork(run).branch) {
      // Nobody carries on now, but the work is paid for: keep the branch for "resume", a person or /drop.
      await removeWorktree(o.repo, run.id, run.branch!, false).catch(() => undefined);
    } else if (run?.id && (run.status === 'failed' || run.status === 'error')) await decideRun(o.repo, run.id, false).catch(() => undefined); // free its worktree
    if (r.action === 'give_up') {
      s.note = r.note;
      return false;
    }
    if (r.action === 'retry') {
      s.prompt = r.prompt;
      if (r.harness) s.harness = r.harness;
      // Start from parts that already passed, so their work is in this part's checkout (no cycles: only passed parts).
      const after = (r.after ?? []).filter((id) => id !== s.id && byId().get(id)?.status === 'passed');
      if (after.length) s.dependsOn = [...new Set([...(s.dependsOn ?? []), ...after])];
      if (r.node === null) delete s.node;
      else if (r.node && o.nodes?.some((n) => n.name === r.node)) s.node = r.node;
    } else {
      for (const n of r.subtasks) {
        const added: PlannedSubtask = { ...n, status: 'pending', attempts: [] };
        plan.subtasks.splice(plan.subtasks.indexOf(s), 0, added);
        emit({ type: 'added', subtask: added });
        if (added.harness) named.add(added.id);
      }
      s.dependsOn = [...new Set([...(s.dependsOn ?? []), ...r.subtasks.map((n) => n.id)])];
    }
    recoveryNotes.set(s.id, r.note);
    await update(s, 'pending', { note: r.note, runId: undefined, branch: undefined });
    return true;
  };

  /** An agent marked out whose reset has passed during this plan can take parts again. */
  const refuel = () => {
    for (const [h, g] of fuel) if (g.state === 'out' && g.resetsAt && g.resetsAt <= Date.now()) fuel.set(h, { state: 'ok' });
  };

  /**
   * Every agent that could do a part is out of usage. That is waiting, not broken: the plan records
   * the earliest reset so an automation can run again then, and the note tells a person when to retry.
   */
  const unavailableAccounts = new Set<HarnessId>();
  const approvedSwitch = (from: HarnessId, to: HarnessId) =>
    from === to || !o.approveProviderSwitch
      ? Promise.resolve(true)
      : o.approveProviderSwitch({ from: { id: from, label: from }, to: { id: to, label: to }, signal: o.signal });
  const routingConfig = (kind: PlannedSubtask['kind'], eligible: Set<HarnessId>, preferred?: HarnessId): KaizenConfig => {
    const assigned = o.config.profiles[kind]?.harness;
    if (!assigned || ((!preferred || preferred === assigned) && eligible.has(assigned) && fuel.get(assigned)?.state !== 'out' && agentProfiles[assigned]?.enabled !== false)) return o.config;
    const profiles = { ...o.config.profiles };
    delete profiles[kind];
    return { ...o.config, profiles };
  };
  const outOfUsage = (eligible: Set<HarnessId>): { note: string; waiting: true; waitUntil?: number } => {
    const resets = [...eligible].map((h) => fuel.get(h)).filter((g) => g !== undefined).filter((g) => g.state === 'out').map((g) => g.resetsAt).filter((t): t is number => typeof t === 'number' && t > Date.now());
    const until = resets.length ? Math.min(...resets) : undefined;
    plan.waiting = true;
    if (until) plan.waitUntil = Math.min(plan.waitUntil ?? until, until);
    return { note: `every agent that can do this is out of usage${until ? ` until ${when(until)}; try again then` : '; try again when one resets'}`, waiting: true, ...(until ? { waitUntil: until } : {}) };
  };

  /**
   * The agent stopped at its usage limit. Mark it out for the rest of the plan and, when another
   * agent can do the part, continue there from the stopped run's branch without spending a retry.
   * Returns true when the part was handled (re-queued, or parked with the reason).
   */
  const failOver = async (s: PlannedSubtask, run: RunRecord, profile: Profile, tail: string[], eligible: Set<HarnessId>): Promise<boolean> => {
    const hit = run.limitHit;
    if (run.providerUnavailable || run.accountUnavailable) unavailableAccounts.add(profile.harness);
    if (hit) fuel.set(profile.harness, { state: 'out', resetsAt: hit.resetsAt });
    if (!failover && !run.providerUnavailable && !run.accountUnavailable) return false;
    const candidates = new Set([...eligible].filter((h) => !unavailableAccounts.has(h)));
    const reason = (run.providerUnavailable || run.accountUnavailable) ? 'because the provider became unavailable' : 'at its usage limit';
    refuel();
    let next: Profile | undefined;
    let declined = false;
    while (candidates.size && !o.signal?.aborted) {
      let candidate: Profile;
      try { candidate = route(s.kind, candidates, routingConfig(s.kind, candidates), undefined, fuel, agentProfiles); }
      catch { break; }
      if (await approvedSwitch(profile.harness, candidate.harness)) { next = candidate; break; }
      declined = true;
      candidates.delete(candidate.harness);
    }
    if (!next) {
      const wait = [...candidates].some((h) => (fuel.get(h)?.resetsAt ?? 0) > Date.now()) ? outOfUsage(candidates) : undefined;
      const note = wait?.note ?? (declined ? 'Provider switch declined. Resume to retry this part.' : 'Open Settings to connect an agent that can finish this part.');
      if (!profile.readOnly && run.branch && run.startSha) {
        run.diff = await diffStat(o.repo, run.startSha, run.branch).catch(() => run.diff);
      }
      emit({ type: 'recover', id: s.id, action: 'give_up', note });
      await update(s, 'error', { runId: run.id, summary: run.summary, ...leftWork(run), ...wait, note });
      return true;
    }
    const kept = !profile.readOnly && run.branch;
    const last = (run.providerUnavailable || run.accountUnavailable) ? undefined : run.summary?.trim() || tail.filter(Boolean).slice(-3).join(' | ');
    s.carry = `${profile.harness} started this part and stopped ${reason}.${kept ? ' Its unfinished work is already committed in this checkout: check what is done, keep what is right, and finish the task.' : ''}${last ? ` Its last output: ${last.slice(0, 600)}` : ''}`;
    if (kept) { s.resumeFrom = run.branch; s.resumeRun = run.id; }
    s.harness = next.harness;
    emit({ type: 'recover', id: s.id, action: 'failover', note: `${next.harness} is continuing this part.` });
    await update(s, 'pending', { runId: undefined, branch: undefined, note: `${next.harness} is continuing this part.` });
    return true;
  };

  /**
   * Before a part runs, give its agent the skills the manager said it needs. One install (or one
   * question) per agent and skill per plan, even when several parts need it at once.
   */
  const gaps = new Map<string, Promise<GapResult>>();
  /** The person's Claude Code and Codex skills and MCP servers, read once per plan. */
  let setup: Promise<{ skills: FoundSkill[]; mcp: FoundMcp[] }> | undefined;
  const theirSetup = () => (setup ??= (async () => {
    const ex = exclusions(o.repo);
    const [skills, mcp] = await Promise.all([discoverSkills({ repo: o.repo, home: o.home, exclude: ex }), discoverMcp({ repo: o.repo, home: o.home, exclude: ex })]);
    return { skills, mcp };
  })().catch(() => ({ skills: [], mcp: [] })));
  /** Per part: MCP servers from the person's other agents, passed for that run only. */
  const passed = new Map<string, McpSpec[]>();
  const fillNeeds = async (s: PlannedSubtask, agent: HarnessId) => {
    for (const need of s.needs ?? []) {
      // Something the person has in Claude Code or Codex: pass the server or inline the skill, install nothing.
      const theirs = await theirSetup();
      if (need.startsWith('mcp:')) {
        const found = theirs.mcp.find((m) => m.name === need.slice(4));
        const spec = found ? shareableMcp([found], agent)[0] : undefined;
        if (found && spec) {
          passed.set(s.id, [...(passed.get(s.id) ?? []).filter((x) => x.name !== spec.name), spec]);
          emit({ type: 'skill', id: s.id, agent, need, status: 'present', note: `${found.name} from ${found.source}, passed for this part` });
          continue;
        }
      } else {
        const found = theirs.skills.find((f) => f.name === need);
        if (found && !hasSkillFolder(agent)) {
          s.skills = [...new Set([...(s.skills ?? []), need])];
          emit({ type: 'skill', id: s.id, agent, need, status: 'present', note: `${need} from ${found.source}, given to ${agent} in its prompt` });
          continue;
        }
      }
      const key = `${agent}:${need}`;
      if (!gaps.has(key)) {
        gaps.set(key, fillGap(agent, need, {
          home: o.home, repo: o.repo, why: s.title,
          ask: o.askPerson ? async (q) => {
            emit({ type: 'agent-ask', id: s.id, question: q });
            return o.askPerson!(q, s.id);
          } : undefined,
        }).catch((err): GapResult => ({ agent, need, status: 'missing', note: `could not install ${need}: ${(err as Error).message}` })));
      }
      const r = await gaps.get(key)!;
      emit({ type: 'skill', id: s.id, agent, need, status: r.status, note: r.note, ...(r.source ? { source: r.source } : {}) });
      if ((r.status === 'installed' || r.status === 'present') && !need.startsWith('mcp:')) s.skills = [...new Set([...(s.skills ?? []), need])];
      if (r.status !== 'installed' && r.status !== 'present') s.note = [s.note, `without ${need}: ${r.note}`].filter(Boolean).join('; ');
    }
  };

  const running = new Map<string, Promise<void>>();
  const unreachable = new Set<string>();
  const done = (s: PlannedSubtask) => !['pending', 'running'].includes(s.status);

  /**
   * The device pool: when this computer is already busy, a part that could run anywhere goes to the
   * linked machine with the most room. Parts that lean on this machine (connectors, skills, several
   * branches, device work) stay.
   */
  const spread = async (s: PlannedSubtask, branches: number) => {
    const nodes = (o.nodes ?? []).filter((n) => !unreachable.has(n.name));
    if (s.node || !nodes.length || o.config.pool === false || s.combine || s.resumeFrom || branches > 1 || (s.job && s.job !== 'code') || s.connectors?.length || s.skills?.length || s.needs?.length) return;
    const others = [...running.keys()].filter((id) => id !== s.id).map((id) => byId().get(id));
    const here = others.filter((x) => x && !x.node).length;
    if (!here) return;
    const [resources, infos] = await Promise.all([localResources(), Promise.all(nodes.map(async (n) => ({ n, info: await nodeInfo(n) })))]);
    const pick = placePart(s, { resources, running: here }, infos.filter((x) => x.info).map(({ n, info }) => ({ name: n.name, harnesses: info!.harnesses, resources: info!.abilities?.resources, running: others.filter((x) => x?.node === n.name).length })));
    if (!pick) return;
    s.node = pick;
    emit({ type: 'recover', id: s.id, action: 'placed', note: `This computer is busy, so ${pick} takes this part.` });
  };

  const start = (s: PlannedSubtask) => {
    const job = (async () => {
      // Kai's note from the last recovery describes why this attempt started, not how it ends.
      if (s.note && s.note === recoveryNotes.get(s.id)) delete s.note;
      const map = byId();
      const dependencies = s.combine ? s.base ?? [] : (s.dependsOn ?? []).map((d) => map.get(d)?.branch).filter((b): b is string => Boolean(b));
      // Start with the saved attempt, then merge prerequisites that finished since it ran.
      const after = s.resumeFrom ? [...new Set([s.resumeFrom, ...dependencies])] : dependencies;
      await spread(s, after.length);
      const node = s.node && !unreachable.has(s.node) ? o.nodes?.find((n) => n.name === s.node) : undefined;
      // A device part acts on that node's own screen: no code goes over, its drafts wait on the node.
      if (node && s.job === 'device') return startRemote(s, node);
      // Connectors are set up on this machine, so a part that uses one runs here.
      if (node && after.length <= 1 && !s.connectors?.length) return startRemote(s, node, after[0]);
      if (s.node) s.note = `ran here: ${!node ? `node ${s.node} is not linked` : s.connectors?.length ? 'its connectors are on this machine' : 'it builds on several parts'}`;
      // Connectors reach the agent only through the gate; agents that cannot take MCP servers cannot use them.
      const known = (s.connectors ?? []).filter((n) => o.connectors?.[n]);
      const tools = known.map((n) => gateSpec(n, o.connectors![n]!, { draftsDir: draftsDir(), planId: plan.id, subtaskId: s.id, title: s.title }));
      // A device part here: this machine's own device server (changes become drafts unless trusted).
      if (s.job === 'device') tools.push(deviceSpec(o.config.nodeName ?? 'this-machine', await loadDevice(), { draftsDir: draftsDir(), planId: plan.id, subtaskId: s.id, title: s.title, files: s.files }));
      const supported = tools.length ? MCP_AGENTS([...o.available]) : [...o.available];
      const eligible = new Set(supported.filter((h) => !unavailableAccounts.has(h)));
      refuel();
      let profile: Profile;
      try {
        const forced = s.harness && eligible.has(s.harness) && fuel.get(s.harness)?.state !== 'out' ? { harness: s.harness } : undefined;
        // The learner orders only a part's first try, and never one the manager assigned by name.
        const reorder = learner && !s.harness && !s.combine && !s.attempts?.length
          ? (k: typeof s.kind, hs: HarnessId[]) => {
            const c = learner.choose(k, partFeatures(s), hs);
            if (c.active) learned.set(s.id, c);
            return c.order;
          }
          : undefined;
        profile = await routeOrForge(s.kind, s.prompt, eligible, routingConfig(s.kind, eligible, forced?.harness), forced, {
          fuel, agents: agentProfiles, learn: reorder, forgeHint: tools.length ? undefined : s.forge,
          onForge: (agent) => emit({ type: 'forged', id: s.id, agent: agent.id, role: agent.role, engine: agent.engine.type === 'harness' ? agent.engine.harness : agent.engine.label }),
        });
        // A task job writes only to its own scratch folder, so it is never held to read-only.
        if ((s.job === 'task' || s.job === 'device') && profile.readOnly) profile = { ...profile, readOnly: false };
        // Code that will be checked starts cheap; a part that already failed goes to the strong model.
        const failed = [...(s.earlier ?? []), ...(s.attempts ?? [])].some((a) => !a.limit && !a.paused);
        const isChecked = Boolean(o.config.verify) || o.config.manager?.reviewCode !== false;
        if (!failed && isChecked && retries > 0 && !s.combine && (s.job ?? 'code') === 'code') profile = cheapStart(profile, s.kind, o.config, agentProfiles);
      } catch (err) {
        const allOut = eligible.size > 0 && [...eligible].every((h) => fuel.get(h)?.state === 'out');
        return update(s, 'error', allOut && [...eligible].some((h) => (fuel.get(h)?.resetsAt ?? 0) > Date.now())
          ? outOfUsage(eligible)
          : { note: 'Open Settings to connect an agent that can finish this part.' });
      }
      const assigned = s.harness ?? o.config.profiles[s.kind]?.harness;
      if (assigned && !(await approvedSwitch(assigned, profile.harness))) {
        return update(s, 'error', { note: 'Provider switch declined. Resume to choose another agent.' });
      }
      if (o.signal?.aborted) return update(s, 'skipped', { note: 'stopped by you' });
      await update(s, 'running', { profile });
      if (s.needs?.length) await fillNeeds(s, profile.harness);
      const ac = new AbortController();
      const stop = () => ac.abort();
      o.signal?.addEventListener('abort', stop, { once: true });
      controllers.set(s.id, ac);
      const tail: string[] = [];
      let run: RunRecord | undefined;
      // Skills this agent does not load itself travel in its prompt, trimmed.
      // Written alongside the work, from the code as it was before; one set serves every retry.
      if (o.config.manager?.specTests && o.config.verify && o.config.manager.reviewCode !== false && !s.combine && !profile.readOnly && (s.job ?? 'code') === 'code' && ['implement', 'debug'].includes(s.kind) && !specs.has(s.id)) {
        specs.set(s.id, writeSpecTests(pickJudge(profile.harness, o.judge, o.brain) ?? o.brain, { repo: o.repo, ref: after[0] ?? 'HEAD', task: s.prompt, files: s.files, verify: o.config.verify }, ac.signal));
      }
      const part = await skillsForPart(s.combine ? s.prompt : subtaskPrompt(s, plan, o.memory, lastHandoff), profile.harness, s.skills ?? [], (await theirSetup()).skills);
      const servers = passed.get(s.id) ?? [];
      try {
        run = await executeRun({
          repo: o.repo,
          task: part.prompt,
          files: s.files,
          kind: s.kind,
          profile,
          config: o.config,
          after: after.length ? after : undefined,
          ...(s.resumeFrom && o.config.manager?.reviewCode !== false ? { continues: true } : {}), // the review decides
          keepConflicts: s.combine,
          mcp: ask.spec(s.id),
          skills: part.skills,
          ...(servers.length ? { servers } : {}),
          ...(s.job === 'task' || s.job === 'device' ? { job: 'task' as const } : {}),
          ...(tools.length ? { tools } : {}),
          planId: plan.id,
          subtaskId: s.id,
          title: s.title,
          maxBudgetUsd: plan.limitUsd ? Math.max(0.01, plan.limitUsd - spent()) : undefined,
          signal: ac.signal,
          ...(o.approveWorker ? { approve: (request) => o.approveWorker!({
            ...request, planId: plan.id, subtaskId: s.id, title: s.title, harness: profile.harness,
          }) } : {}),
          onStart: async (runId) => {
            s.runId = runId;
            await savePlan(o.repo, plan);
          },
          onEvent: (event) => {
            if ((event.kind === 'error' || event.kind === 'log') && event.text) {
              tail.push(event.text);
              if (tail.length > 8) tail.shift();
            }
            if (event.kind !== 'error') emit({ type: 'run-event', id: s.id, event, activity: activityOf(event) });
          },
        });
      } catch (err) {
        tail.push((err as Error).message);
      } finally {
        controllers.delete(s.id);
        o.signal?.removeEventListener('abort', stop);
      }
      charge(run?.usage);
      if (run?.startSha && !(s.resumeFrom && s.baseSha)) s.baseSha = run.startSha;
      // The new branch owns the saved commits. Count them before releasing the previous branch.
      if (s.resumeFrom && run?.branch) {
        if (s.baseSha) run.diff = await diffStat(o.repo, s.baseSha, run.branch).catch(() => run?.diff);
        const stopped = s.resumeRun ?? [...(s.attempts ?? [])].reverse().find((a) => a.limit)?.runId;
        delete s.resumeFrom;
        delete s.resumeRun;
        if (stopped) await decideRun(o.repo, stopped, false).catch(() => undefined);
      }
      // The skeptical evaluator: a reviewer from another vendor than the worker grades the result
      // against the part's "done" checks. A task job has no tests, so this is its only check; a code
      // part is reviewed after its tests passed (tests stay the first gate).
      const retried = Boolean(run?.startSha && s.baseSha !== run.startSha);
      let rejected: Attempt['rejected'];
      const reviewable = run?.status === 'passed' && !s.combine && (run.job === 'task' || (o.config.manager?.reviewCode !== false && !profile.readOnly && run.startSha && ((run.diff?.files ?? 0) > 0 || retried)));
      if (run && reviewable) {
        let judge = pickJudge(profile.harness, o.judge, o.brain) ?? o.brain;
        const done = doneChecks(s);
        emit({ type: 'run-event', id: s.id, event: { t: Date.now(), kind: 'state', state: 'focused', text: `${judge.label} is checking the result against ${done.length} checks` } });
        const spec = run.job === 'task' ? undefined : await specs.get(s.id);
        const extra = spec && await runSpecTests(run.cwd, spec).then((result) => ({ code: spec.code, result }), () => undefined);
        if (extra) emit({ type: 'run-event', id: s.id, event: { t: Date.now(), kind: 'log', text: `Tests written from the request: ${extra.result.passed ? 'all pass' : 'some fail, the reviewer decides who is right'}` } });
        const check = async (reviewer: Backend) => run.job === 'task'
          ? reviewTask(reviewer, { task: s.prompt, done, summary: run.summary, workspace: run.workspace, drafts: await listDrafts({ planId: plan.id }).then((ds) => ds.filter((d) => d.subtaskId === s.id && d.status === 'pending')).catch(() => []) }, ac.signal)
          : reviewCode(reviewer, { task: s.prompt, done, summary: run.summary, retried, tested: run.verify?.passed === true, ...(extra ? { spec: extra } : {}), diff: await diffText(run.cwd, s.baseSha!).catch(() => '') }, ac.signal);
        let r = await check(judge);
        const other = judge === o.brain ? o.judge : o.brain;
        if (r.ran === false && other && other.id !== judge.id && !ac.signal.aborted && (!o.approveProviderSwitch || await o.approveProviderSwitch({ from: judge, to: other, signal: ac.signal }))) {
          judge = other;
          r = await check(judge);
        }
        // A code part already passed its tests; a reviewer that could not run does not undo that. A
        // task job has no other check, so there it still fails.
        const skipped = r.ran === false && run.job !== 'task';
        if (!skipped) {
          run.check = { kind: 'review', passed: r.passed, reason: r.reason, by: judge.label, ...(r.checks ? { checks: r.checks } : {}) };
          if (!r.passed) run.status = 'failed';
          await new RunStore(o.repo).save(run);
          if (!r.passed) {
            const commit = run.branch ? await revParse(o.repo, run.branch).catch(() => undefined) : undefined;
            rejected = { reason: r.reason, by: judge.label, ...(commit ? { commit } : {}) };
          }
        }
        const met = r.checks ? ` (${r.checks.filter((c) => c.met).length} of ${r.checks.length} checks met)` : '';
        emit({ type: 'run-event', id: s.id, event: skipped ? { t: Date.now(), kind: 'log', text: 'Tests passed.' } : { t: Date.now(), kind: 'verify', state: r.passed ? 'proud' : 'sad', text: `${r.passed ? 'checked by review' : 'review found a problem'}${met}: ${r.reason}` } });
      }
      // Paused because memory ran low: back in the queue, it starts again when there is room.
      if (pausedForMemory.delete(s.id) && !guard.stopped) {
        s.attempts = [...(s.attempts ?? []), { runId: run?.id, harness: profile.harness, ...(profile.model ? { model: profile.model } : {}), status: 'error', paused: true, ...measure(run) }];
        if (run?.id) await decideRun(o.repo, run.id, false).catch(() => undefined); // free its worktree; it starts over
        return update(s, 'pending', { runId: undefined, branch: undefined, note: 'paused: memory ran low, starts again when there is room' });
      }
      // Stopped by the person from the office: no retry, no failover.
      if (stoppedByPerson.delete(s.id) || guard.stopped) {
        s.attempts = [...(s.attempts ?? []), { runId: run?.id, harness: profile.harness, ...(profile.model ? { model: profile.model } : {}), status: 'error', ...measure(run) }];
        steer.inbox.delete(s.id);
        return update(s, 'error', { runId: run?.id, summary: run?.summary, note: 'stopped by you' });
      }
      const status: SubtaskStatus = run?.status ?? 'error';
      s.attempts = [...(s.attempts ?? []), { runId: run?.id, harness: profile.harness, ...(profile.model ? { model: profile.model } : {}), status, ...(run?.limitHit ? { limit: true } : {}), ...measure(run), ...(rejected ? { rejected } : {}) }];
      if (run && (run.limitHit || run.providerUnavailable || run.accountUnavailable) && !ac.signal.aborted && (await failOver(s, run, profile, tail, eligible))) return;
      if (status === 'passed') return update(s, 'passed', { runId: run!.id, branch: run!.branch, summary: run!.summary, diff: run!.diff, ...(run!.check ? { check: run!.check } : {}), ...(run!.workspace ? { workspace: run!.workspace } : {}) });
      if (await recoverFrom(s, run, tail.slice(-8))) return;
      const saved = s.resumeFrom ? {
        branch: s.resumeFrom, runId: s.resumeRun,
        diff: s.baseSha ? await diffStat(o.repo, s.baseSha, s.resumeFrom).catch(() => undefined) : undefined,
      } : {};
      await update(s, status, { runId: run?.id, summary: run?.summary, ...(run ? leftWork(run) : saved), ...(run?.check ? { check: run.check } : {}), note: s.note ?? (ac.signal.aborted && plan.stopped ? 'stopped: budget used up'
        : run?.check && !run.check.passed ? `review: ${run.check.reason}`
          : run?.verify && !run.verify.passed ? `verify \`${run.verify.command}\` failed (exit ${run.verify.exitCode})`
            : 'This part needs another attempt.') });
    })();
    running.set(s.id, job.finally(() => running.delete(s.id)));
  };

  /** A part for a linked node: sent with its starting commit, brought back and verified here. */
  const startRemote = async (s: PlannedSubtask, node: LinkedNode, afterBranch?: string) => {
    await update(s, 'running', { profile: { harness: s.harness ?? 'claude' }, note: `on ${node.name}` });
    let run: RunRecord | undefined;
    const errors: string[] = [];
    try {
      run = await runOnNode({
        node, repo: o.repo, base: await revParse(o.repo, afterBranch ?? 'HEAD'), task: subtaskPrompt(s, plan, o.memory, lastHandoff), kind: s.kind, title: s.title,
        harness: s.harness, skills: s.skills, config: o.config, planId: plan.id, subtaskId: s.id, signal: o.signal,
        readOnly: ['plan', 'review', 'explain'].includes(s.kind),
        files: s.files,
        ...(s.job === 'device' ? { job: 'device' as const } : {}),
        onStart: (id) => { s.runId = id; },
        onEvent: (event) => {
          if (event.kind === 'error' && event.text) errors.push(event.text);
          if (event.kind !== 'error') emit({ type: 'run-event', id: s.id, event });
        },
        ask: async (question) => {
          const a = await answerAgent(question, `${planContext()}\nAsking agent (on node ${node.name}) works on: ${s.title}: ${s.prompt}`, o.memory, o.brain, o.signal);
          if ('answer' in a) {
            emit({ type: 'agent-answer', id: s.id, question, answer: a.answer, by: 'manager' });
            return a.answer;
          }
          emit({ type: 'agent-ask', id: s.id, question: a.escalate });
          const said = o.askPerson ? await o.askPerson(a.escalate, s.id) : undefined;
          const answer = said?.trim() ? await translateAnswer(a.escalate, said, o.fast, o.signal) : 'The person is not available. Make the most conservative reasonable choice and say so in your handoff.';
          emit({ type: 'agent-answer', id: s.id, question, answer, by: said?.trim() ? 'person' : 'manager' });
          return answer;
        },
      });
    } catch (err) {
      return update(s, 'error', { note: (err as Error).message });
    }
    charge(run.usage);
    // The node did not answer at all: run the part here instead of spending retries on it.
    if (run.status === 'error' && errors.some((e) => /fetch failed|ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ETIMEDOUT|timed? ?out|closed the connection/i.test(e))) {
      unreachable.add(node.name);
      delete s.node;
      emit({ type: 'recover', id: s.id, action: 'retry', note: `${node.name} did not answer, so this part runs here.` });
      return update(s, 'pending', { note: `${node.name} did not answer; running here`, runId: undefined });
    }
    s.attempts = [...(s.attempts ?? []), { runId: run.id, harness: run.profile.harness, status: run.status, ...measure(run) }];
    s.profile = run.profile;
    if (run.status === 'passed') return update(s, 'passed', { runId: run.id, branch: run.branch, summary: run.summary, diff: run.diff, note: `on ${node.name}` });
    // A node that failed or could not be reached: the manager may retry, here or there.
    if (await recoverFrom(s, run, [])) return;
    await update(s, run.status, { runId: run.id, summary: run.summary });
  };

  const schedule = async () => {
    await guard.ready;
    while (plan.subtasks.some((s) => !done(s))) {
      if (o.signal?.aborted || overBudget() || guard.stopped) {
        const why = o.signal?.aborted || guard.stopped ? 'stopped' : overDollars() ? 'budget used up' : 'token budget used up';
        for (const s of plan.subtasks.filter((x) => x.status === 'pending')) await update(s, 'skipped', { note: why });
        if (!running.size) break;
      }
      const map = byId();
      for (const s of plan.subtasks.filter((x) => x.status === 'pending')) {
        const deps = (s.dependsOn ?? []).map((d) => map.get(d)).filter((d): d is PlannedSubtask => Boolean(d));
        const broken = deps.find((d) => done(d) && d.status !== 'passed');
        if (broken) {
          await update(s, 'skipped', { note: `needs "${broken.title}", which did not pass` });
          continue;
        }
        const busy = plan.subtasks.some((r) => r !== s && (r.status === 'running' || running.has(r.id)) && filesOverlap(r.files, s.files));
        if (deps.every((d) => d.status === 'passed') && guard.allowed(limit, running.size) && !busy && !running.has(s.id)) start(s);
      }
      if (!running.size) {
        // Nothing can start and nothing is running: whatever is left waits on something that never ran.
        for (const s of plan.subtasks.filter((x) => x.status === 'pending')) await update(s, 'skipped', { note: 'its dependencies never ran' });
        break;
      }
      await Promise.race(running.values());
    }
    await Promise.all(running.values());
  };

  try {
    await schedule();
    // A review that passed with high-severity findings has found work, not finished it: one round of
    // fix parts, each starting from what the review looked at.
    if (o.config.manager?.fixReviews !== false && !overBudget() && !o.signal?.aborted) {
      const fixes: PlannedSubtask[] = [];
      for (const r of plan.subtasks.filter((s) => s.kind === 'review' && s.status === 'passed' && !s.fixes)) {
        const findings = seriousFindings(r.summary);
        if (!findings.length || plan.subtasks.some((s) => s.fixes === r.id)) continue;
        const reviewed = (r.dependsOn ?? []).filter((d) => byId().get(d)?.status === 'passed');
        const fix: PlannedSubtask = {
          id: `fix-${r.id}`, title: `Fix what "${r.title.slice(0, 60)}" found`, kind: 'debug', prompt: fixPrompt(r, findings),
          files: [], dependsOn: reviewed, status: 'pending', attempts: [], fixes: r.id,
        };
        emit({ type: 'recover', id: r.id, action: 'retry', note: `The review found ${findings.length} high-severity issue${findings.length > 1 ? 's' : ''}, so Kai added a part to fix ${findings.length > 1 ? 'them' : 'it'}.` });
        fixes.push(fix);
      }
      for (const f of fixes) {
        plan.subtasks.push(f);
        emit({ type: 'added', subtask: f });
      }
      if (fixes.length) await schedule();
    }
    // Parallel parts may each pass and still conflict with each other. Find out now, not at /keep.
    const passed = plan.subtasks.filter((s) => s.status === 'passed' && s.branch && !s.combine);
    if (passed.length > 1 && !overBudget() && !o.signal?.aborted) {
      const trial = await trialMerge(o.repo, passed.map((s) => s.branch!), plan.id);
      if (!trial.ok) {
        emit({ type: 'conflict', files: trial.files, branch: trial.branch });
        const combine: PlannedSubtask = {
          id: 'combine',
          title: 'Combine the parts',
          kind: 'implement',
          prompt: combinePrompt(passed, trial.files),
          files: trial.files,
          status: 'pending',
          attempts: [],
          combine: true,
          base: passed.map((s) => s.branch!),
        };
        plan.subtasks.push(combine);
        emit({ type: 'added', subtask: combine });
        await schedule();
      }
    }
  } finally {
    unregister();
    guard.close();
    await ask.close();
  }
  plan.status = 'done';
  plan.endedAt = new Date().toISOString();
  const drafts = (await listDrafts({ planId: plan.id, status: 'pending' }).catch(() => [])).length;
  if (drafts) plan.drafts = drafts;
  await savePlan(o.repo, plan);
  if (handoffOn) {
    const files = new Map<string, string[]>();
    for (const s of plan.subtasks) if (s.status === 'passed' && s.branch) files.set(s.id, await changedFiles(o.repo, s.branch));
    await writeHandoff(o.repo, plan.id, planHandoff(plan, { files, verify: o.config.verify }));
  }
  await logManager(o.repo, { kind: 'outcome', planId: plan.id, parts: plan.subtasks.map((s) => ({ id: s.id, harness: s.profile?.harness, status: s.status, attempts: s.attempts?.length ?? 0 })), costUsd: plan.usage?.costUsd }, log);
  for (const s of plan.subtasks) {
    const l = learned.get(s.id);
    await logManager(o.repo, {
      kind: 'part', planId: plan.id, partId: s.id, title: s.title.slice(0, 120), features: partFeatures(s), candidates, chosenBy: named.has(s.id) ? 'manager' : l ? 'learner' : 'router',
      tries: (s.attempts ?? []).map(({ runId: _, note: __, rejected: ___, ...t }) => t), status: s.status,
      ...(l ? { learned: { chosen: l.chosen!, p: l.p!, epsilon: l.epsilon!, explored: Boolean(l.explored), rows: l.rows, scored: l.scored! } } : {}),
    }, log);
  }
  if (log && plan.subtasks.length) await noteRepo(o.repo);
  const report = planReport(plan);
  emit({ type: 'done', plan, report });
  return plan;
}

/**
 * Keep merges every verified part in plan order (dependencies first), or only the combining part
 * when there is one. Before anything is merged, a trial merge proves all of it applies cleanly:
 * either everything lands or nothing does. Drop discards every part.
 */
/**
 * Keep or drop a finished plan. `only` keeps just those verified parts and drops the rest; it is
 * refused when the parts were combined into one, since the combined branch holds all of them.
 */
export async function decidePlan(repo: string, id: string, keep: boolean, only?: string[]): Promise<PlanRecord> {
  return serializeDecision(repo, 'plan-verdict', () => applyPlanDecision(repo, id, keep, only));
}

async function applyPlanDecision(repo: string, id: string, keep: boolean, only?: string[]): Promise<PlanRecord> {
  const plan = await getPlan(repo, id);
  if (!plan) throw new Error(`No plan ${id}.`);
  if (plan.status === 'running') throw new Error(`Plan ${id} is still running.`);
  if (plan.status === 'dropped' && !keep) return plan;
  if (plan.status === 'kept' && keep && (!only || plan.subtasks.filter((part) => part.status === 'kept').every((part) => only.includes(part.id)))) return plan;
  if (plan.status === 'kept' || plan.status === 'dropped') throw new Error(`Plan ${id} was already ${plan.status}.`);
  const store = new RunStore(repo);
  if (!keep) {
    const runs = await Promise.all(plan.subtasks.map((part) => part.runId ? store.get(part.runId) : undefined));
    if (runs.some((run) => run?.status === 'kept')) throw new Error('Some changes were already kept. Finish Keep to reconcile the plan.');
  }
  const combine = plan.subtasks.find((s) => s.combine && s.status === 'passed');
  if (keep && only && combine) throw new Error('These parts were combined into one branch: keep the whole plan, or drop it.');
  const take = (s: PlannedSubtask) => keep && s.status === 'passed' && (combine ? s === combine : true) && (!only || only.includes(s.id));
  if (keep) {
    const selected = plan.subtasks.filter(take);
    if (!selected.length) throw new Error('No part passed verify, so there is nothing to keep. /drop discards the plan.');
    const recorded = await Promise.all(selected.map((part) => part.runId ? store.get(part.runId) : undefined));
    if (recorded.some((run) => run?.status === 'dropped')) throw new Error('A selected run was already dropped.');
    const branches = selected.filter((part, index) => part.branch && recorded[index]?.status !== 'kept').map((part) => part.branch!);
    if (branches.length) {
      const target = await currentBranch(repo);
      const verify = (await loadConfig(repo)).verify;
      const trial = await trialMerge(repo, branches, `${id}-keep`, verify ? async (checkout) => {
        await assertTrusted(repo);
        const result = await runVerify(verify, checkout);
        if (!result.passed) throw new Error(`Nothing was merged: the prepared result failed verification (exit ${result.exitCode}).\n${result.tail}`);
      } : undefined);
      if (!trial.ok) throw new Error(`Nothing was merged: the parts conflict on ${trial.files.join(', ') || trial.branch}. Ask Kai to combine them, or /drop.`);
      if (await currentBranch(repo) !== target) throw new Error('The current branch changed. Review the plan before trying Keep again.');
      await applyPreparedMerge(repo, trial.head);
    }
  }
  const taken = new Set(plan.subtasks.filter(take).map((s) => s.id)); // before statuses change below
  for (const s of plan.subtasks) {
    if (!s.runId || !['passed', 'failed', 'error'].includes(s.status)) continue;
    const run = await decideRun(repo, s.runId, take(s), s.baseSha);
    s.status = combine && keep && s !== combine && s.status === 'passed' ? 'kept' : run.status;
  }
  // Dropping a plan drops what it queued too, so rejected work can never be sent later. Keeping sends nothing:
  // drafts are approved one by one (or all at once) on their own.
  if (!keep) for (const d of await listDrafts({ planId: id, status: 'pending' }).catch(() => [])) await dropDraft(d.id).catch(() => undefined);
  plan.status = keep ? 'kept' : 'dropped';
  const shape = plan.adapt;
  if (shape) await updatePerson((p) => noteVerdict(p, shape, keep));
  await savePlan(repo, plan);
  const config = await loadConfig(repo).catch(() => undefined);
  await logManager(repo, { kind: 'verdict', planId: id, keep, parts: plan.subtasks.map((s) => ({ id: s.id, harness: s.profile?.harness, taken: taken.has(s.id) })) }, config?.manager?.log !== false);
  return plan;
}
