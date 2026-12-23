/** Kai's emotes. Every one maps to a real event; nothing is guessed. */
export type KaiState =
  | 'idle'
  | 'happy'
  | 'thinking'
  | 'focused'
  | 'calling'
  | 'proud'
  | 'sad'
  | 'surprised'
  | 'love';

/** Built-in harnesses, plus any ACP, CLI or API agent the person adds (see agents/registry.ts). */
export type BuiltinHarness = 'claude' | 'codex' | 'opencode' | 'hermes' | 'gemini';
export type HarnessId = BuiltinHarness | (string & {});

export type TaskKind = 'plan' | 'implement' | 'debug' | 'mechanical' | 'review' | 'explain';

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** Which harness, model and effort a task runs with. */
export interface Profile {
  harness: HarnessId;
  model?: string;
  /** `model` is a cheaper start: the model that takes over when a check fails (climb.ts). */
  climbTo?: string;
  effort?: Effort;
  /** Read-only runs never get write access (reviews, explanations). */
  readOnly?: boolean;
  /** A makeshift specialist prompt the forge wrote for this run; it goes in front of the task. */
  brief?: string;
  /** The makeshift agent this run uses, when the forge built one. */
  forged?: string;
  /** One line on why this agent got the work, for the person ("good at long-context work"). */
  why?: string;
}

export interface Usage {
  inputTokens?: number;
  outputTokens?: number;
  cachedTokens?: number;
  costUsd?: number;
  /** Plan limit windows, when the harness reports them. Primary is the short one (5 hours), secondary the long one (7 days). */
  rateLimits?: { primary?: RateWindow; secondary?: RateWindow };
}

/** How full one usage-limit window is. */
export interface RateWindow {
  /** 0–100, when the harness says. */
  usedPct?: number;
  /** The harness's own verdict when it gives no percentage: near the limit ('warn') or over it ('out'). */
  status?: 'ok' | 'warn' | 'out';
  windowMin?: number;
  /** Epoch milliseconds. */
  resetsAt?: number;
}

/** An agent stopped because its plan's usage limit (or credit) ran out. */
export interface LimitHit {
  harness: HarnessId;
  at: number;
  /** Epoch milliseconds, when known. */
  resetsAt?: number;
  text: string;
}

/** One normalised event, whatever harness produced it. */
export interface KaizenEvent {
  t: number;
  kind: 'state' | 'log' | 'tool' | 'usage' | 'verify' | 'error' | 'result';
  state?: KaiState;
  text?: string;
  usage?: Usage;
}

export type RunStatus = 'running' | 'passed' | 'failed' | 'error' | 'kept' | 'dropped';

export interface VerifyResult {
  command: string;
  passed: boolean;
  exitCode: number | null;
  durationMs: number;
  tail: string;
}

export interface RunRecord {
  id: string;
  task: string;
  kind: TaskKind;
  profile: Profile;
  repo: string;
  cwd: string;
  branch?: string;
  baseBranch?: string;
  /** Immutable diff endpoints for a kept run after its worktree branch is removed. */
  keptChanges?: { base: string; head: string };
  startedAt: string;
  endedAt?: string;
  status: RunStatus;
  /** Process that owned this local run when it was dispatched. */
  ownerPid?: number;
  harnessExit?: number | null;
  usage?: Usage;
  verify?: VerifyResult;
  diff?: { files: number; insertions: number; deletions: number };
  summary?: string;
  /** The agent finished but changed no files: why, in a few words, when it said it was blocked. */
  blocked?: string;
  /** Set when the run is one subtask of a manager plan. */
  planId?: string;
  subtaskId?: string;
  title?: string;
  /** Set when a linked node did the work; the result was still verified here. */
  node?: string;
  /** Set when the agent stopped at its usage limit; the run's branch holds its unfinished work. */
  limitHit?: LimitHit;
  accountUnavailable?: true;
  providerUnavailable?: true;
  /** "task" runs are not code: they work in `workspace` and are checked by review, not tests. */
  job?: 'code' | 'task';
  workspace?: string;
  /** A task run's check: a model from another vendor read the result against the task. Weaker than tests. */
  check?: { kind: 'review'; passed: boolean; reason: string; by?: string; checks?: { check: string; met: boolean; why?: string }[] };
  /** The agent exited cleanly but its handoff lists work left to do. */
  unfinished?: boolean;
  /** The commit the agent started from (after any earlier parts were merged in): the reviewer reads the diff from here. */
  startSha?: string;
}
