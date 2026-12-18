import type { McpSpec, ShellSpec } from '../adapters/types.js';
import type { LimitHit, Profile, Usage } from './types.js';

/**
 * A live conversation with one agent (docs/plans/full-parity.md, milestone 1). `Adapter.run` sends
 * one prompt and waits for the process to end; a session stays open, so the person can talk to the
 * agent, redirect it mid-turn, answer what it asks, and come back to it later.
 */
export interface SessionOptions {
  cwd: string;
  profile: Profile;
  shell?: ShellSpec;
  mcp?: McpSpec;
  servers?: McpSpec[];
  mods?: string[];
  /** Carry on an earlier session of this agent. `fork` leaves the original as it was. */
  resume?: { id: string; fork?: boolean };
}

export type SessionInput = { type: 'text'; text: string } | { type: 'image'; path: string };

export type SessionEvent =
  /**
   * The agent is connected. `id` is the agent's own session id: the one to resume by. `effort` is
   * the one in use, which is lower than asked when the model does not support that.
   */
  | { type: 'ready'; id: string; model?: string; effort?: string }
  | { type: 'turn'; state: 'started' | 'done' | 'interrupted' }
  | { type: 'turn'; state: 'failed'; error: string; limitHit?: Omit<LimitHit, 'harness'> }
  /** Reply text as it streams, never shortened. */
  | { type: 'text'; delta: string }
  | { type: 'tool'; id: string; name: string; state: 'running' | 'done' | 'failed'; input?: string; output?: string }
  | { type: 'diff'; path: string; patch: string }
  | { type: 'usage'; usage: Usage }
  /** The agent waits for `answer(id, …)`. */
  | { type: 'request'; id: string; kind: 'command' | 'network' | 'file' | 'question'; text: string }
  | { type: 'request-cancelled'; id: string }
  /** Last event of every session. `error` is set when it ended by itself. */
  | { type: 'closed'; error?: string };

/** `allow` and `refuse` for commands, hosts and files; `text` answers a question. */
export type SessionAnswer = { type: 'allow' } | { type: 'refuse'; why?: string } | { type: 'text'; text: string };

export interface AgentSession {
  /** Undefined until `ready`. */
  readonly id: string | undefined;
  /** What this agent supports. Calling something it does not support rejects. */
  readonly can: { steer: boolean; fork: boolean; compact: boolean };
  /** Every event from the start, for one reader. Ends after `closed`. */
  readonly events: AsyncIterable<SessionEvent>;
  /**
   * Start a turn, or redirect the one running when `can.steer`. Without `can.steer` a message sent
   * mid-turn rejects. Resolves once the agent has accepted it, not when the turn ends.
   */
  send(input: SessionInput[]): Promise<'started' | 'steered'>;
  /** Only a person's decision may become `allow`. Never pass on text an agent produced. */
  answer(requestId: string, answer: SessionAnswer): Promise<void>;
  /** Stop the running turn and keep the session. Does nothing when no turn runs. */
  interrupt(): Promise<void>;
  compact(): Promise<void>;
  /** A new session with the same history. */
  fork(): Promise<AgentSession>;
  /** End the process. Requests still waiting are refused. Safe to call twice. */
  close(): Promise<void>;
}

/**
 * The `events` of a session: what the agent's process pushes, held until the reader asks for it.
 * Ends after `closed`; anything pushed later is ignored.
 */
export class EventFeed implements AsyncIterable<SessionEvent> {
  private queue: SessionEvent[] = [];
  private wake?: () => void;
  private ended = false;
  private read = false;

  push(e: SessionEvent): void {
    if (this.ended) return;
    if (e.type === 'closed') this.ended = true;
    this.queue.push(e);
    this.wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<SessionEvent> {
    if (this.read) throw new Error('These events already have a reader.');
    this.read = true;
    for (;;) {
      const e = this.queue.shift();
      if (e) {
        yield e;
        if (e.type === 'closed') return;
      } else await new Promise<void>((ok) => { this.wake = ok; });
    }
  }
}
