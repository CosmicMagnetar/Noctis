import { adapterFor, isReadOnlyAgent } from '../adapters/index.js';
import type { McpSpec, WorkerApproval } from '../adapters/types.js';
import type { KaizenConfig } from './config.js';
import { commitAll, createWorktree, currentBranch, diffStat, isClean, mergeInto, mergeKeepingMarkers, removeWorktree, revParse } from './git.js';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { runHandoff, writeHandoff } from './handoff.js';
import { kaizenHome, recordRun, when } from './ledger.js';
import { accountUnavailable, detectLimit, handoffLimit, providerUnavailable, unfinished } from './limits.js';
import { ignoreInKaizen } from './log.js';
import { RunStore } from './store.js';
import { assertTrusted } from './trust.js';
import { loadProfiles, shellOf } from './profiles.js';
import type { KaizenEvent, Profile, RunRecord, TaskKind } from './types.js';
import { repoContext } from './repo-context.js';
import { runVerify } from './verify.js';
import { resolveRunMods } from '../mods/store.js';

export interface StartRun {
  repo: string;
  task: string;
  files?: string[];
  kind: TaskKind;
  profile: Profile;
  config: KaizenConfig;
  inPlace?: boolean;
  onEvent?: (e: KaizenEvent) => void;
  /** Called once the run has an id and a record on disk, before the agent starts. */
  onStart?: (id: string) => void | Promise<void>;
  signal?: AbortSignal;
  approve?: (request: WorkerApproval & { runId: string }) => Promise<boolean>;
  /** Start from these runs' branches instead of HEAD: the first is the base, the rest are merged in. */
  after?: string[];
  /** `after` already holds an earlier try at this same task, and the tests or a review will show whether it was finished: changing nothing may be right. */
  continues?: boolean;
  /** ask_manager, injected by the orchestrator. */
  mcp?: McpSpec;
  /** The harness's own skills the manager picked for this run. */
  skills?: string[];
  /** Part of a manager plan. */
  planId?: string;
  subtaskId?: string;
  /** Short name for lists; the task itself may be a long subtask prompt. */
  title?: string;
  /** Merge `after` branches even when they conflict, leaving markers for the agent to resolve. */
  keepConflicts?: boolean;
  /** Overrides config.maxBudgetUsd for this run (what is left of a plan's budget). */
  maxBudgetUsd?: number;
  /** "task": not code. Runs in a scratch folder under ~/.kaizen/jobs with no worktree and no verify. */
  job?: 'code' | 'task';
  /** Gated connectors (see connectors.ts gateSpec). */
  tools?: McpSpec[];
  /** The person's own MCP servers from Claude Code or Codex (see skills/discover.ts shareableMcp). */
  servers?: McpSpec[];
}

/**
 * One supervised run: isolate -> agent -> commit -> Noctis's own verify -> record.
 * The run never merges itself; a person keeps or drops it.
 */
/** How agents say a change was refused or impossible. Only read when the run changed no files. */
const BLOCKED = /\b(couldn'?t|could not|can'?t|cannot|unable to|was (denied|blocked|refused)|were (denied|blocked|refused)|permission|not allowed|needs? (your )?approval)\b/i;

/** Commit an unfinished run's edits on its own branch and record what they changed. */
export async function saveUnfinished(run: RunRecord): Promise<void> {
  if (!run.branch) return;
  await commitAll(run.cwd, `wip: ${run.task.slice(0, 50)} (stopped on ${run.profile.harness})`);
  if (run.startSha && !run.planId) run.diff = await diffStat(run.repo, run.startSha, run.branch);
}

export async function executeRun(opts: StartRun): Promise<RunRecord> {
  // A chat-only agent cannot change files, so its runs are read-only whatever was asked.
  if (isReadOnlyAgent(opts.profile.harness)) opts = { ...opts, profile: { ...opts.profile, readOnly: true } };
  // The repo's own hooks and MCP servers would run inside the agent: only after the person trusted them.
  await assertTrusted(opts.repo);
  // Before the clean check below, so an earlier run's records never count as the person's changes.
  await ignoreInKaizen(opts.repo, 'runs/', 'worktrees/');
  const store = new RunStore(opts.repo);
  const id = RunStore.newId();
  // Appends are chained so the log keeps the order events happened in, even when the
  // adapter fires them without waiting.
  let queue: Promise<void> = Promise.resolve();
  const emit = (e: KaizenEvent): Promise<void> => {
    opts.onEvent?.(e);
    queue = queue.then(() => store.append(id, e));
    return queue;
  };

  // A task job (not code) works in its own scratch folder: no worktree, no repo state to protect.
  const task = opts.job === 'task';
  const baseBranch = task ? undefined : await currentBranch(opts.repo);
  // A read-only part (a review) that depends on other parts gets a worktree on their branches: it must
  // see and verify their work, not the base branch.
  const readsBranches = Boolean(opts.profile.readOnly && opts.after?.length);
  const isolate = !task && opts.config.worktrees && !opts.inPlace && (!opts.profile.readOnly || readsBranches);
  if (!task && !isolate && !opts.profile.readOnly && !(await isClean(opts.repo))) {
    throw new Error('Working tree has uncommitted changes. Commit or stash them, or drop --in-place.');
  }
  const [base, ...more] = opts.after ?? [];
  const wt = isolate ? await createWorktree(opts.repo, id, base ?? 'HEAD') : undefined;
  const workspace = task ? join(kaizenHome(), 'jobs', id) : undefined;
  if (workspace) await mkdir(workspace, { recursive: true, mode: 0o700 });
  const cwd = workspace ?? wt?.path ?? opts.repo;
  if (wt && more.length) {
    try {
      for (const branch of more) {
        if (opts.keepConflicts) await mergeKeepingMarkers(cwd, branch);
        else await mergeInto(cwd, branch);
      }
    } catch (err) {
      // A run record does not exist yet. Release this scratch checkout, leaving its inputs intact.
      await removeWorktree(opts.repo, id, wt.branch, true).catch(() => undefined);
      throw err;
    }
  }
  if (isolate && !opts.planId && !(await isClean(opts.repo))) {
    opts.onEvent?.({ t: Date.now(), kind: 'log', text: 'Your uncommitted changes are not part of this run: it starts from your last commit.' });
  }
  const startSha = wt ? await revParse(cwd, 'HEAD').catch(() => undefined) : undefined;

  const run: RunRecord = {
    ...(task ? { job: 'task' as const, workspace } : {}),
    id,
    task: opts.task,
    kind: opts.kind,
    profile: opts.profile,
    repo: opts.repo,
    cwd,
    branch: wt?.branch,
    baseBranch,
    ...(startSha ? { startSha } : {}),
    startedAt: new Date().toISOString(),
    status: 'running',
    ownerPid: process.pid,
    ...(opts.planId ? { planId: opts.planId, subtaskId: opts.subtaskId } : {}),
    ...(opts.title ? { title: opts.title } : {}),
  };
  await store.save(run);
  await opts.onStart?.(id);
  await emit({ t: Date.now(), kind: 'state', state: 'thinking', text: `${opts.kind} via ${opts.profile.harness}${opts.profile.model ? ` (${opts.profile.model})` : ''}` });

  const adapter = adapterFor(opts.profile.harness);
  const agent = (await loadProfiles(opts.config))[opts.profile.harness];
  if (!adapter.run) throw new Error(`${adapter.name} is detected but not drivable yet.`);

  // Profile mods: paths as given, or stored mods compiled for this harness (approved ones only).
  const runMods = await resolveRunMods(opts.profile.harness, agent?.mods);
  for (const why of runMods.skipped) await emit({ t: Date.now(), kind: 'log', text: `mod not loaded: ${why}` });
  const { model, effort } = opts.profile;
  const connectors = [...(opts.tools ?? []), ...(opts.servers ?? [])].map((s) => s.name).join(', ');
  const lost = Object.entries({ model, effort, connectors }).filter(([k, v]) => v && adapter.ignores?.includes(k as 'model')).map(([k, v]) => `${k} (${v})`);
  if (lost.length) await emit({ t: Date.now(), kind: 'log', text: `${adapter.name} does not take these settings from Noctis, so it runs without them: ${lost.join(', ')}` });
  // Any adapter's error or log text may say the plan ran out; the parsers catch the structured cases.
  let seenAccountFailure = false;
  let seenProviderFailure = false;
  let seenLimit: ReturnType<typeof detectLimit>;
  try {
    if (opts.signal?.aborted) throw new Error('You stopped this run before the agent started.');
    const context = task ? '' : await repoContext(cwd, opts.files);
    const taskPrompt = opts.profile.brief ? `${opts.profile.brief}\n\nTask: ${opts.task}` : opts.task;
    const res = await adapter.run({
      prompt: [taskPrompt, context].filter(Boolean).join('\n\n'),
      cwd,
      profile: opts.profile,
      verifyCommand: task ? undefined : opts.config.verify,
      ...(opts.approve ? { approve: (request: WorkerApproval) => opts.approve!({ ...request, runId: id }) } : {}),
      maxBudgetUsd: opts.maxBudgetUsd ?? opts.config.maxBudgetUsd,
      signal: opts.signal,
      mcp: opts.mcp,
      skills: [...new Set([...(opts.skills ?? []), ...(agent?.skills ?? [])])],
      tools: opts.tools,
      ...(opts.servers?.length ? { servers: opts.servers } : {}),
      job: opts.job,
      shell: { policy: shellOf(agent), network: agent?.network === true, allow: agent?.allow ?? [], ...(agent?.domains?.length ? { domains: agent.domains } : {}) },
      mods: runMods.dirs,
      onEvent: (e) => {
        // Raw output and errors only: the agent's own messages ('log' with a state) may be about rate-limit code.
        if (e.text && (e.kind === 'error' || (e.kind === 'log' && !e.state))) seenLimit ??= detectLimit(e.text);
        if (e.text && (e.kind === 'error' || (e.kind === 'log' && !e.state)) && providerUnavailable(e.text)) {
          seenProviderFailure = true;
          seenAccountFailure ||= accountUnavailable(e.text);
          if (opts.planId) return;
        }
        void emit(e);
      },
    });
    run.harnessExit = res.exitCode;
    run.usage = res.usage;
    run.summary = res.summary?.slice(0, 4000);

    const agentOk = res.exitCode === 0 && !res.failed;
    // A clean exit can still be a stop at the limit: the handoff says so.
    const hit = res.limitHit ?? (agentOk ? handoffLimit(res.summary) : seenLimit);
    if (!agentOk && seenAccountFailure && !hit?.resetsAt) run.accountUnavailable = true;
    if (hit && !run.accountUnavailable) run.limitHit = { harness: opts.profile.harness, ...hit };
    if (!agentOk && seenProviderFailure && !run.limitHit) run.providerUnavailable = true;
    if (run.providerUnavailable || run.limitHit) {
      if (run.providerUnavailable && !opts.planId) await emit({ t: Date.now(), kind: 'state', text: `${opts.profile.harness} is unavailable` });
      else if (run.limitHit) await emit({ t: Date.now(), kind: 'error', state: 'sad', text: `${opts.profile.harness} hit its usage limit${run.limitHit.resetsAt ? ` (resets ${when(run.limitHit.resetsAt)})` : ''}` });
    } else if (!agentOk && !opts.planId) {
      await emit({ t: Date.now(), kind: 'state', state: 'sad', text: opts.signal?.aborted ? 'You stopped this run.' : 'agent did not finish; skipping verify' });
    } else if (agentOk && !task && !opts.profile.readOnly) {
      if (wt) {
        await commitAll(cwd, `noctis: ${opts.task.slice(0, 60)}`);
        run.diff = await diffStat(opts.repo, base ?? baseBranch!, wt.branch); // from where this run actually started
      }
      if (opts.config.verify) {
        await emit({ t: Date.now(), kind: 'state', state: 'focused', text: `verifying: ${opts.config.verify}` });
        run.verify = await runVerify(opts.config.verify, cwd);
        await emit({
          t: Date.now(),
          kind: 'verify',
          state: run.verify.passed ? 'proud' : 'sad',
          text: run.verify.passed ? `verify passed in ${Math.round(run.verify.durationMs / 1000)}s` : `verify failed (exit ${run.verify.exitCode})`,
        });
      }
    }
    // A change the agent says it could not make is not a pass: "passed, 0 files" hid refused writes.
    // Not when it carries on from an earlier try: that work may be complete, so the tests and the review decide.
    if (agentOk && !task && !opts.continues && !opts.profile.readOnly && run.diff && run.diff.files === 0 && BLOCKED.test(run.summary ?? '')) {
      run.blocked = (run.summary ?? '').split(/(?<=[.!?])\s/)[0]!.slice(0, 200);
      await emit({ t: Date.now(), kind: 'error', state: 'sad', text: `changed nothing: ${run.blocked}` });
    }
    // A handoff that lists what is left is not a finished part, whatever the tests say.
    if (agentOk && !run.limitHit && unfinished(run.summary)) {
      run.unfinished = true;
      await emit({ t: Date.now(), kind: 'error', state: 'sad', text: 'the agent says work is left to do' });
    }
    run.status = !agentOk ? 'error' : run.limitHit || run.blocked || run.unfinished || (run.verify && !run.verify.passed) ? 'failed' : 'passed';
  } catch (err) {
    run.status = 'error';
    await emit({ t: Date.now(), kind: 'error', state: 'sad', text: String((err as Error).message ?? err) });
  }

  // Commit what a stopped agent got done: keep merges commits and then removes the checkout, so loose edits would be lost.
  if (run.status === 'error' && wt && !opts.profile.readOnly) {
    await saveUnfinished(run).catch((err: Error) => emit({ t: Date.now(), kind: 'error', state: 'sad', text: `Could not commit the unfinished edits (${err.message}). They are in ${cwd}` }));
  }

  // A review's worktree was only for reading: nothing to keep, so it goes now.
  if (readsBranches && wt) {
    await removeWorktree(opts.repo, id, wt.branch, true).catch(() => undefined);
    delete run.branch;
  }
  await queue;
  run.endedAt = new Date().toISOString();
  await store.save(run);
  await recordRun(opts.profile.harness, run.usage, run.limitHit);
  // A lone code run leaves a handoff too; a plan writes one for all its parts when it ends.
  if (!opts.planId && wt && !opts.profile.readOnly && opts.config.handoff !== false) await writeHandoff(opts.repo, id, runHandoff(run));
  // Parts of a plan are kept or dropped together, so only lone runs get this hint.
  if (run.status === 'passed' && !opts.profile.readOnly && wt && !opts.planId) {
    await emit({ t: Date.now(), kind: 'state', state: 'calling', text: `ready to review: noctis keep ${id}  or  noctis drop ${id}` });
  }
  return run;
}
