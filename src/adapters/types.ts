import type { ShellPolicy } from '../core/profiles.js';
import type { AgentSession, SessionOptions } from '../core/session.js';
import type { HarnessId, KaizenEvent, LimitHit, Profile, Usage } from '../core/types.js';

export interface Detection {
  id: HarnessId;
  name: string;
  installed: boolean;
  /** Noctis can drive it headless today (others are detected only). */
  runnable: boolean;
  path?: string;
  version?: string;
  configDir?: string;
}

/** A stdio MCP server Noctis injects into a run: today only `ask_manager`. */
export interface McpSpec {
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
}

export interface WorkerApproval {
  kind: 'command' | 'network';
  text: string;
  signal: AbortSignal;
}

export interface RunOptions {
  prompt: string;
  cwd: string;
  profile: Profile;
  /** The command Noctis will run afterwards; agents may run it too, but their result is not trusted. */
  verifyCommand?: string;
  approve?: (request: WorkerApproval) => Promise<boolean>;
  maxBudgetUsd?: number;
  signal?: AbortSignal;
  /** Injected so the agent can ask Noctis's manager instead of guessing or stopping. */
  mcp?: McpSpec;
  /** The harness's own installed skills the manager wants used for this subtask. */
  skills?: string[];
  /** Connectors, each behind Noctis's gate: read tools work, act tools become drafts. */
  tools?: McpSpec[];
  /** The person's own MCP servers from Claude Code or Codex that this agent lacks, passed as they are. */
  servers?: McpSpec[];
  /** "task": not code. The cwd is a scratch folder, there is no repo and no verify command. */
  job?: 'code' | 'task';
  /** The agent's shell policy from its profile (default: sandboxed, no network). */
  shell?: ShellSpec;
  /** Mods: plugin folders or .zip files to load for this run, where the harness supports it. */
  mods?: string[];
  onEvent: (e: KaizenEvent) => void;
}

export interface ShellSpec {
  policy: ShellPolicy;
  network: boolean;
  /** Hosts a sandboxed shell may reach besides the package registries ("api.example.com"). */
  domains?: string[];
  /** Extra allowed command prefixes for the allowlist policy. */
  allow: string[];
}

/** Commands every policy allows: read-only git, plus the verify command. */
export function allowedCommands(opts: Pick<RunOptions, 'verifyCommand' | 'shell'>): string[] {
  return ['git status', 'git diff', 'git log', 'git show', ...(opts.verifyCommand ? [opts.verifyCommand] : []), ...(opts.shell?.allow ?? [])];
}

/** True when `command` starts with one of the allowed prefixes (on a word boundary) and chains nothing else. */
export function commandAllowed(command: string, allowed: string[]): boolean {
  const c = command.trim().replace(/^(?:bash|sh|zsh)\s+-l?c\s+(['"])([\s\S]*)\1$/, '$2').trim();
  if (/[;&|`$<>]|\n/.test(c.replace(/'[^']*'|"[^"$`]*"/g, ''))) return false; // no chaining, substitution or redirection
  return allowed.some((a) => c === a || c.startsWith(`${a} `));
}

/** ask_manager first, then the gated connectors, then the person's own servers. */
export function allMcp(opts: Pick<RunOptions, 'mcp' | 'tools' | 'servers'>): McpSpec[] {
  return [...(opts.mcp ? [opts.mcp] : []), ...(opts.tools ?? []), ...(opts.servers ?? [])];
}

/** kaizenBrief for one run, from its options. */
export function briefFor(opts: Pick<RunOptions, 'verifyCommand' | 'profile' | 'skills' | 'tools' | 'job'>, ask: boolean): string {
  return kaizenBrief(opts.verifyCommand, opts.profile.readOnly, { ask, skills: opts.skills, task: opts.job === 'task', tools: opts.tools?.map((t) => t.name) });
}

export interface AdapterResult {
  exitCode: number | null;
  usage?: Usage;
  /** The agent's last message: its handoff. */
  summary?: string;
  failed?: boolean;
  /** The agent stopped because its usage limit ran out. */
  limitHit?: Omit<LimitHit, 'harness'>;
}

/** What a parser pulls out of one line of a harness's machine output. */
export interface Parsed {
  events: KaizenEvent[];
  usage?: Usage;
  summary?: string;
  /** The harness reported failure even if the process exited 0. */
  failed?: boolean;
  limitHit?: Omit<LimitHit, 'harness'>;
}

export interface Adapter {
  id: HarnessId;
  name: string;
  bin: string;
  configDir: string;
  runnable: boolean;
  /** What Noctis has no way to pass on to this agent. A run that asks for one of these says so. */
  ignores?: Array<'model' | 'effort' | 'connectors'>;
  run?(opts: RunOptions): Promise<AdapterResult>;
  /** A live session, for agents that support one; the others only have `run`. */
  open?(opts: SessionOptions): Promise<AgentSession>;
}

/** The contract Noctis gives every harness, whatever its own instructions say. */
/** limits.ts reads **Left** as unfinished work, so agents are told what belongs there. */
const LEFT_RULE = 'Under **Left**, list only parts of this task you did not finish, or write "none". Suggestions and doubts go under **Notes**.';

export function kaizenBrief(verifyCommand?: string, readOnly?: boolean, extra: { ask?: boolean; skills?: string[]; task?: boolean; tools?: string[] } = {}): string {
  const lines = extra.task
    ? [
        'You are running under Noctis, which supervises this task. It is not a coding task.',
        'The current folder is your scratch space: put any files you produce here. Do not change files anywhere else.',
        'Noctis checks the result against the task before the person sees it, so do the whole task; if it cannot be done as asked, say so plainly.',
        'End with a short handoff: what you did, what you produced (file names), what is left. '
          + LEFT_RULE,
      ]
    : [
        'You are running under Noctis, which supervises this task.',
        readOnly ? 'This is a read-only task: do not modify files.' : 'Make the smallest change that fully solves the task. Read files before editing them.',
        verifyCommand
          ? `When you finish, Noctis runs \`${verifyCommand}\` itself in this checkout. Do not weaken or skip tests to make it pass; if the task cannot be done as specified, say so plainly.`
          : 'When you finish, say exactly how the change should be verified.',
        'End with a short handoff: what you changed, what you decided, what is left. ' + LEFT_RULE,
      ];
  if (extra.tools?.length) {
    lines.push(`Connectors for this task: ${extra.tools.join(', ')}. Reading through them works normally. Anything that acts (send, post, reply, create, delete…) is saved as a draft for the person to approve instead of happening now; that is expected, not an error. Make each draft complete and final, do not retry it, and list the draft ids in your handoff.`);
  }
  if (extra.ask) lines.push('If you need a decision or a fact you do not have, call the ask_manager tool with one clear question instead of guessing or stopping. Keep working on other parts while you wait only if they do not depend on the answer. Call check_in after each major step: the person may have a question for you or want a report.');
  if (extra.skills?.length) lines.push(`Use these installed skills where they fit: ${extra.skills.join(', ')}.`);
  return lines.join('\n');
}

/** Fold a parsed line's usage into the run's: later token totals win, limit windows accumulate. */
export function mergeUsage(a: Usage | undefined, b: Usage | undefined): Usage | undefined {
  if (!b) return a;
  const rateLimits = a?.rateLimits || b.rateLimits ? { ...a?.rateLimits, ...b.rateLimits } : undefined;
  const tokens = b.inputTokens !== undefined || b.outputTokens !== undefined || b.costUsd !== undefined;
  const base = tokens ? { ...b } : { ...a, ...b };
  delete base.rateLimits;
  return rateLimits ? { ...base, rateLimits } : base;
}

export function now(): number {
  return Date.now();
}
