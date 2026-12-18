/**
 * The person steering a running plan from the office: stop one part, ask it something, or have
 * it report to Kai now. Plans register here while they run (in this process only), so the serve
 * API can reach a part's abort controller and its inbox.
 *
 * Agents cannot be pushed to mid-run, so questions and report requests wait in the part's inbox.
 * The agent gets them the next time it calls `check_in` (or `ask_manager`), which every agent is
 * told to call between steps.
 */

export type SteerKind = 'ask' | 'report';

export interface SteerNote {
  kind: SteerKind;
  text: string;
  at: number;
}

/** What the office reads about a part while it runs. */
export interface LivePart {
  id: string;
  title: string;
  status: string;
  runId?: string;
  harness?: string;
  node?: string;
  note?: string;
  summary?: string;
}

export type SteerEvent = { type: 'steer'; id: string; action: 'interrupt' | SteerKind | 'delivered' | 'reply'; text: string };

export interface LivePlan {
  id: string;
  part(id: string): LivePart | undefined;
  /** Abort that part's run; it is not retried. False when the part is not running. */
  interrupt(id: string): boolean;
  inbox: Map<string, SteerNote[]>;
  emit(e: SteerEvent): void;
}

const live = new Map<string, LivePlan>();

export function registerPlan(p: LivePlan): () => void {
  live.set(p.id, p);
  return () => {
    if (live.get(p.id) === p) live.delete(p.id);
  };
}

export function livePlan(id: string): LivePlan | undefined {
  return live.get(id);
}

export class SteerError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

function runningPart(planId: string, partId: string): { plan: LivePlan; part: LivePart } {
  const plan = live.get(planId);
  if (!plan) throw new SteerError('That plan is not running any more.', 409);
  const part = plan.part(partId);
  if (!part) throw new SteerError('No such part in this plan.', 404);
  if (part.status !== 'running') throw new SteerError(`That part is ${part.status === 'pending' ? 'still waiting to start' : 'not running'}.`, 409);
  return { plan, part };
}

export function interruptPart(planId: string, partId: string): { ok: true } {
  const { plan } = runningPart(planId, partId);
  if (!plan.interrupt(partId)) throw new SteerError('That part is not running.', 409);
  plan.emit({ type: 'steer', id: partId, action: 'interrupt', text: 'You stopped this part.' });
  return { ok: true };
}

export const REPORT_NOTE = 'Kai asks for a report now. Stop starting new work, finish the step you are on, and end with your handoff: what is done, what is left, and anything blocking you.';

/** Queue a question or a report request for a running part. */
export function messagePart(planId: string, partId: string, kind: SteerKind, text = ''): { queued: number } {
  const { plan } = runningPart(planId, partId);
  const body = kind === 'report' ? REPORT_NOTE : text.trim().slice(0, 2000);
  if (!body) throw new SteerError('Write the question first.', 400);
  const box = plan.inbox.get(partId) ?? [];
  box.push({ kind, text: body, at: Date.now() });
  plan.inbox.set(partId, box.slice(-10));
  plan.emit({ type: 'steer', id: partId, action: kind, text: kind === 'report' ? 'Report to me now, please.' : body });
  return { queued: plan.inbox.get(partId)!.length };
}

/** Hand the part its waiting messages, as the text it reads. Empty when there are none. */
export function takeInbox(plan: Pick<LivePlan, 'inbox' | 'emit'>, partId: string): string {
  const box = plan.inbox.get(partId);
  if (!box?.length) return '';
  plan.inbox.delete(partId);
  plan.emit({ type: 'steer', id: partId, action: 'delivered', text: `Passed on ${box.length} message${box.length > 1 ? 's' : ''}.` });
  return box
    .map((n) => (n.kind === 'report'
      ? REPORT_NOTE
      : `The person asks you, through Kai: ${n.text}\nAnswer it by calling ask_manager with a question that starts "For the person:" followed by your answer, then carry on.`))
    .join('\n\n');
}

/** An agent's reply meant for the person, not a question for the manager. */
export function replyForPerson(question: string): string | undefined {
  const m = question.match(/^\s*(?:for the person|report)\s*:\s*([\s\S]+)$/i);
  return m?.[1]?.trim() || undefined;
}
