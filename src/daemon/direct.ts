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

const MAX_EVENTS = 256;
const REQUEST_MS = 120_000;

/** A project-local bridge. Only the authenticated HTTP handler calls answer. */
export class DirectSessions {
  private current?: {
    id: string;
    harness: string;
    agent: AgentSession;
    entries: Array<{ sequence: number; event: SessionEvent }>;
    sequence: number;
    closed: boolean;
  };
  private starting = false;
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
      const session = { id: randomUUID(), harness, agent, entries: [], sequence: 0, closed: false };
      this.current = session;
      void this.read(session);
      return { id: session.id, harness, can: agent.can };
    } finally {
      this.starting = false;
    }
  }

  private clear(id: string) {
    const pending = this.pending.get(id);
    if (pending) clearTimeout(pending.timer);
    this.pending.delete(id);
  }

  private async read(session: NonNullable<DirectSessions['current']>) {
    const record = (event: SessionEvent) => {
      session.entries.push({ sequence: ++session.sequence, event });
      if (session.entries.length > MAX_EVENTS) session.entries.shift();
    };
    try {
      for await (const event of session.agent.events) {
        if (event.type === 'request') {
          const id = randomUUID();
          const pending: Pending = {
            request: { id, sessionId: session.id, harness: session.harness, kind: event.kind, text: event.text.slice(0, 16_000), expiresAt: Date.now() + REQUEST_MS },
            nativeId: event.id,
            timer: setTimeout(() => {
              if (this.pending.get(id) !== pending) return;
              this.clear(id);
              void session.agent.answer(event.id, { type: 'refuse', why: 'Approval expired.' }).catch(() => undefined);
            }, REQUEST_MS).unref(),
          };
          this.pending.set(id, pending);
          continue; // The Inbox is the only source of answerable request IDs.
        }
        if (event.type === 'request-cancelled' || event.type === 'closed' || (event.type === 'turn' && event.state !== 'started')) {
          for (const [id, pending] of this.pending) {
            if (pending.request.sessionId !== session.id) continue;
            if (event.type !== 'request-cancelled' || pending.nativeId === event.id) this.clear(id);
          }
        }
        if (event.type !== 'request-cancelled') record(event);
      }
    } catch (err) {
      record({ type: 'closed', error: (err as Error).message });
      await session.agent.close().catch(() => undefined);
    } finally {
      session.closed = true;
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
      id, harness: session.harness, nativeId: session.agent.id, can: session.agent.can, closed: session.closed,
      cursor: session.sequence, truncated: after < (session.entries[0]?.sequence ?? 1) - 1,
      events: session.entries.filter((entry) => entry.sequence > after),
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
    this.clear(id); // Claim before awaiting the adapter so a second caller cannot answer twice.
    await session.agent.answer(pending.nativeId, answer);
    return true;
  }

  async control(id: string, action: 'send' | 'interrupt' | 'close', text?: string) {
    const session = this.current;
    if (!session || session.id !== id || session.closed) return false;
    if (action === 'send') await session.agent.send([{ type: 'text', text: text! }]);
    if (action === 'interrupt') await session.agent.interrupt();
    if (action === 'close') {
      for (const [key, pending] of this.pending) if (pending.request.sessionId === id) this.clear(key);
      await session.agent.close();
    }
    return true;
  }
}
