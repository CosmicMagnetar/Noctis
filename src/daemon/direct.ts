import type { WorkerApproval } from '../adapters/types.js';
import { randomUUID } from 'node:crypto';
import type { AgentSession, SessionAnswer, SessionEvent } from '../core/session.js';

type RequestEvent = Extract<SessionEvent, { type: 'request' }>;
interface InboxRequest {
  id: string;
  sessionId: string;
  harness: string;
  kind: RequestEvent['kind'];
  text: string;
  expiresAt: number;
  title?: string;
  planId?: string;
  subtaskId?: string;
}
interface Pending {
  request: InboxRequest;
  nativeId: string;
  timer: NodeJS.Timeout;
}

/** What a page needs to show the whole conversation again after a reload, beside the agent's own events. */
export type LiveEvent =
  | SessionEvent
  | { type: 'sent'; text: string }
  /** The agent did not take the last `sent` message. */
  | { type: 'unsent'; error: string }
  | { type: 'answered'; id: string; kind: RequestEvent['kind']; text: string; answer: 'allow' | 'refuse' | 'text' | 'expired' | 'cancelled'; reply?: string };

// Replies stream in small pieces, one event each, so a long session has thousands of them.
const MAX_EVENTS = 20_000;
const MAX_CHARS = 4_000_000;
/** For a part of a plan: the run is waiting and may have its own deadline. */
const REQUEST_MS = 120_000;
/** For a live session: the person is there, but may be reading. */
const LIVE_REQUEST_MS = 600_000;
const STOP_MS = 10_000;

/** A project-local bridge. Only the authenticated HTTP handler calls answer. */
export class DirectSessions {
  private current?: {
    id: string;
    harness: string;
    agent: AgentSession;
    entries: Array<{ sequence: number; event: LiveEvent; size: number }>;
    size: number;
    sequence: number;
    turn: boolean;
    turnEnded: Set<() => void>;
    closed: boolean;
  };
  private starting = false;
  private stopped = false;
  private pending = new Map<string, Pending>();
  private workerRequests = new Map<string, { request: InboxRequest; resolve: (answer: boolean) => void }>();

  approveWorker = (scope: WorkerApproval & { runId: string; planId: string; subtaskId?: string; title: string; harness: string }): Promise<boolean> => {
    if (scope.signal.aborted || scope.text.length > 16_000) return Promise.resolve(false);
    const id = randomUUID();
    const request: InboxRequest = {
      id, sessionId: scope.runId, harness: scope.harness, kind: scope.kind,
      title: scope.title, planId: scope.planId, subtaskId: scope.subtaskId, text: scope.text, expiresAt: Date.now() + REQUEST_MS,
    };
    return new Promise<boolean>((resolve) => {
      const finish = (approved: boolean) => {
        if (!this.workerRequests.delete(id)) return;
        clearTimeout(timer);
        scope.signal.removeEventListener('abort', abort);
        resolve(approved);
      };
      const abort = () => finish(false);
      const timer = setTimeout(abort, REQUEST_MS).unref();
      this.workerRequests.set(id, { request, resolve: finish });
      scope.signal.addEventListener('abort', abort, { once: true });
    });
  };

  async open(harness: string, launch: () => Promise<AgentSession>) {
    if (this.starting || (this.current && !this.current.closed)) throw new Error('Close the current live session first.');
    this.starting = true;
    try {
      const agent = await launch();
      if (this.stopped) {
        await agent.close().catch(() => undefined);
        throw new Error('Noctis is closing.');
      }
      const session = { id: randomUUID(), harness, agent, entries: [], size: 0, sequence: 0, turn: false, turnEnded: new Set<() => void>(), closed: false };
      this.current = session;
      void this.read(session);
      return { id: session.id, harness, can: agent.can };
    } finally {
      this.starting = false;
    }
  }

  /** Noctis is closing or moving to another project: an agent nobody can see must not go on working. */
  async shutdown(): Promise<void> {
    this.stopped = true;
    if (this.current && !this.current.closed) await this.current.agent.close().catch(() => undefined);
  }

  private record(session: NonNullable<DirectSessions['current']>, event: LiveEvent) {
    const size = JSON.stringify(event).length;
    session.entries.push({ sequence: ++session.sequence, event, size });
    session.size += size;
    while (session.entries.length > 1 && (session.entries.length > MAX_EVENTS || session.size > MAX_CHARS)) {
      session.size -= session.entries.shift()!.size;
    }
  }

  /** Stop waiting for a request and say in the history how it ended. */
  private settle(id: string, answer: Extract<LiveEvent, { type: 'answered' }>['answer'], reply?: string) {
    const pending = this.pending.get(id);
    if (!pending) return;
    this.clear(id);
    if (this.current?.id !== pending.request.sessionId) return;
    const { kind, text } = pending.request;
    this.record(this.current, { type: 'answered', id, kind, text, answer, ...(reply === undefined ? {} : { reply }) });
  }

  private clear(id: string) {
    const pending = this.pending.get(id);
    if (pending) clearTimeout(pending.timer);
    this.pending.delete(id);
  }

  private async read(session: NonNullable<DirectSessions['current']>) {
    const endTurn = () => {
      session.turn = false;
      for (const done of session.turnEnded) done();
      session.turnEnded.clear();
    };
    try {
      for await (const event of session.agent.events) {
        if (event.type === 'request') {
          const id = randomUUID();
          const pending: Pending = {
            request: { id, sessionId: session.id, harness: session.harness, kind: event.kind, text: event.text.slice(0, 16_000), expiresAt: Date.now() + LIVE_REQUEST_MS },
            nativeId: event.id,
            timer: setTimeout(() => {
              if (this.pending.get(id) !== pending) return;
              this.settle(id, 'expired');
              void session.agent.answer(event.id, { type: 'refuse', why: 'Approval expired.' }).catch(() => undefined);
            }, LIVE_REQUEST_MS).unref(),
          };
          this.pending.set(id, pending);
          continue; // The Inbox is the only source of answerable request IDs.
        }
        if (event.type === 'request-cancelled' || event.type === 'closed' || (event.type === 'turn' && event.state !== 'started')) {
          for (const [id, pending] of this.pending) {
            if (pending.request.sessionId !== session.id) continue;
            if (event.type !== 'request-cancelled' || pending.nativeId === event.id) this.settle(id, 'cancelled');
          }
        }
        if (event.type !== 'request-cancelled') this.record(session, event);
        if (event.type === 'turn') {
          if (event.state === 'started') session.turn = true;
          else endTurn();
        }
      }
    } catch (err) {
      this.record(session, { type: 'closed', error: (err as Error).message });
      await session.agent.close().catch(() => undefined);
    } finally {
      session.closed = true;
      endTurn();
      for (const [id, pending] of this.pending) if (pending.request.sessionId === session.id) this.clear(id);
    }
  }

  active() {
    const session = this.current;
    return session && !session.closed ? { id: session.id, harness: session.harness } : null;
  }

  requests(): InboxRequest[] {
    return [...this.pending.values(), ...this.workerRequests.values()].map(({ request }) => request);
  }

  status(id: string, after: number) {
    const session = this.current;
    if (!session || session.id !== id) return undefined;
    return {
      id, harness: session.harness, nativeId: session.agent.id, can: session.agent.can, closed: session.closed, turn: session.turn,
      requests: this.requests().filter((request) => request.sessionId === id),
      cursor: session.sequence, truncated: after < (session.entries[0]?.sequence ?? 1) - 1,
      events: session.entries.filter((entry) => entry.sequence > after).map(({ sequence, event }) => ({ sequence, event })),
    };
  }

  async answer(id: string, answer: SessionAnswer) {
    const worker = this.workerRequests.get(id);
    if (worker) {
      if (answer.type === 'text') throw new Error('That response does not match the request.');
      worker.resolve(answer.type === 'allow');
      return true;
    }
    const pending = this.pending.get(id);
    const session = this.current;
    if (!pending || !session || session.closed || pending.request.sessionId !== session.id) return false;
    if (pending.request.kind === 'question' ? answer.type === 'allow' : answer.type === 'text') {
      throw new Error('That response does not match the request.');
    }
    this.settle(id, answer.type, answer.type === 'text' ? answer.text : undefined); // Claim before awaiting the adapter so a second caller cannot answer twice.
    await session.agent.answer(pending.nativeId, answer);
    return true;
  }

  private async say(session: NonNullable<DirectSessions['current']>, text: string) {
    this.record(session, { type: 'sent', text }); // Before sending, so it stands above the reply.
    try {
      await session.agent.send([{ type: 'text', text }]);
    } catch (err) {
      this.record(session, { type: 'unsent', error: (err as Error).message });
      throw err;
    }
  }

  /** Stop the running turn and wait until the agent has really stopped. */
  private async stopTurn(session: NonNullable<DirectSessions['current']>) {
    if (!session.turn) return;
    let done!: () => void;
    const ended = new Promise<boolean>((resolve) => { done = () => resolve(true); });
    session.turnEnded.add(done);
    let timer: NodeJS.Timeout | undefined;
    try {
      await session.agent.interrupt();
      const stopped = await Promise.race([ended, new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), STOP_MS); })]);
      if (!stopped) throw new Error('The agent has not stopped yet, so your message was not sent. Try again in a moment.');
    } finally {
      clearTimeout(timer);
      session.turnEnded.delete(done);
    }
  }

  /** `redirect` changes what a working agent does: a message mid-turn where it can take one, else stop, then send. */
  async control(id: string, action: 'send' | 'redirect' | 'interrupt' | 'close', text?: string) {
    const session = this.current;
    if (!session || session.id !== id || session.closed) return false;
    if (action === 'redirect' && !session.agent.can.steer) {
      await this.stopTurn(session);
      if (session.closed) return false;
    }
    if (action === 'send' || action === 'redirect') await this.say(session, text!);
    if (action === 'interrupt') await session.agent.interrupt();
    if (action === 'close') {
      for (const [key, pending] of this.pending) if (pending.request.sessionId === id) this.settle(key, 'cancelled');
      await session.agent.close();
    }
    return true;
  }
}
