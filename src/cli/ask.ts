import { existsSync } from 'node:fs';
import { brainTokens } from '../core/tokens.js';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pickBackends, type Turn } from '../core/chat.js';
import { kaizenDir } from '../core/config.js';
import { kaizenHome } from '../core/ledger.js';
import type { PlanRecord } from '../core/orchestrate.js';
import { managerTurn, type ManagerEvent, type TurnResult } from '../core/turn.js';

/**
 * `noctis ask "<message>"`: one turn with Kai, without the terminal app. For scripts, CI and other
 * harnesses. The conversation is kept between calls (per repo), so "start", answers to Kai's
 * questions and "resume" work exactly as they do in the app; --new starts over.
 */
export interface AskOptions {
  repo?: string;
  json?: boolean;
  /** Start a plan at once instead of proposing it. */
  yes?: boolean;
  /** Forget the earlier conversation first. */
  fresh?: boolean;
  /** Where progress lines go (stderr by default, so stdout stays the answer). */
  log?: (line: string) => void;
}

const MAX_TURNS = 20;

export function historyFile(repo?: string): string {
  return repo ? join(kaizenDir(repo), 'ask-history.json') : join(kaizenHome(), 'ask-history.json');
}

export async function loadAskHistory(repo?: string): Promise<Turn[]> {
  const f = historyFile(repo);
  if (!existsSync(f)) return [];
  try {
    const h = JSON.parse(await readFile(f, 'utf8'));
    return Array.isArray(h) ? (h as Turn[]).slice(-MAX_TURNS) : [];
  } catch {
    return [];
  }
}

async function saveAskHistory(repo: string | undefined, history: Turn[]): Promise<void> {
  const f = historyFile(repo);
  await mkdir(dirname(f), { recursive: true });
  await writeFile(f, JSON.stringify(history.slice(-MAX_TURNS), null, 2));
}

/** What a script reads back: the decision, Kai's text and, after a run, each part's outcome. */
export function askJson(r: TurnResult): object {
  const d = r.decision;
  return {
    action: r.plan ? 'ran' : r.proposal ? 'proposal' : d.action,
    text: r.text,
    ...(d.action === 'ask' ? { questions: d.questions } : {}),
    ...(r.proposal && d.action === 'plan' ? { subtasks: d.subtasks.map((s) => ({ id: s.id, title: s.title, harness: s.harness, dependsOn: s.dependsOn })) } : {}),
    ...(r.plan ? { plan: planJson(r.plan) } : {}),
    managerTokens: brainTokens(),
    next: r.proposal ? 'start' : d.action === 'ask' ? 'answer the questions' : r.plan && r.plan.subtasks.some((s) => !s.combine && s.status !== 'passed') ? 'resume, keep or drop' : r.plan ? 'keep or drop' : undefined,
  };
}

function planJson(p: PlanRecord): object {
  return {
    id: p.id,
    status: p.status,
    passed: p.subtasks.every((s) => s.combine || s.status === 'passed'),
    usage: p.usage,
    ...(p.managerUsage ? { managerUsage: p.managerUsage } : {}),
    ...(p.unpriced ? { unpriced: true } : {}),
    subtasks: p.subtasks.map((s) => ({ id: s.id, title: s.title, status: s.status, harness: s.profile?.harness ?? s.harness, runId: s.runId, branch: s.branch, note: s.note, attempts: s.attempts?.length ?? 0, ...(s.check ? { check: s.check } : {}) })),
  };
}

function progress(e: ManagerEvent, log: (l: string) => void): void {
  if (e.type === 'status') log(`· ${e.text}`);
  else if (e.type === 'adapt') log(`· ${e.mode}: ${e.why}`);
  else if (e.type === 'orchestra') {
    const o = e.event;
    if (o.type === 'subtask') log(`· ${o.id} ${o.status}${o.label ? ` (${o.label})` : ''}`);
    else if (o.type === 'recover') log(`· ${o.id} ${o.action}: ${o.note}`);
    else if (o.type === 'agent-answer') log(`· ${o.id} asked "${o.question.slice(0, 80)}"; ${o.by === 'manager' ? 'Kai' : 'you'} answered`);
    else if (o.type === 'forged') log(`· ${o.id}: built a makeshift ${o.role}`);
  }
}

export async function ask(message: string, opts: AskOptions = {}): Promise<{ result: TurnResult; exitCode: number }> {
  const log = opts.log ?? ((l: string) => process.stderr.write(`${l}\n`));
  const history = opts.fresh ? [] : await loadAskHistory(opts.repo);
  const ac = new AbortController();
  const stop = () => ac.abort();
  process.once('SIGINT', stop);
  try {
    const result = await managerTurn({
      message, history, repo: opts.repo, backends: await pickBackends(), signal: ac.signal, autoStart: opts.yes,
      emit: (e) => { if (!opts.json) progress(e, log); },
      // No one is at a prompt: an agent's question gets Kai's answer, or none.
      askPerson: async () => undefined,
    });
    await saveAskHistory(opts.repo, [...history, { role: 'user', text: message }, { role: 'kai', text: result.text, ask: result.decision.action === 'ask', proposal: result.proposal }]);
    const failed = result.plan ? result.plan.subtasks.some((s) => !s.combine && s.status !== 'passed') : false;
    return { result, exitCode: failed || result.unavailable ? 1 : 0 };
  } finally {
    process.removeListener('SIGINT', stop);
  }
}
