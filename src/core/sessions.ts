import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { capture } from './exec.js';
import { canResume, getPlan, type PlanRecord } from './orchestrate.js';
import { kaizenDir } from './config.js';
import type { RunRecord } from './types.js';

/**
 * Sessions for the app's Work board: every plan and every run started on its own, each in one lane.
 *   running    work in flight
 *   needs-you  an agent asked a question, or a plan waits for usage to come back
 *   review     finished with verified work to keep or drop
 *   done       kept, dropped, or finished with nothing to keep
 */
export type Lane = 'running' | 'needs-you' | 'review' | 'done';

export interface SessionPart {
  id: string;
  title: string;
  status: string;
  harness?: string;
  branch?: string;
  runId?: string;
  files?: number;
  tokens?: number;
  note?: string;
  /** This part merges the others: when it passed, the plan is kept or dropped as a whole. */
  combine?: boolean;
}

export interface Session {
  id: string;
  kind: 'plan' | 'run';
  title: string;
  lane: Lane;
  status: string;
  startedAt?: string;
  endedAt?: string;
  parts: SessionPart[];
  tokens: number;
  costUsd: number;
  /** Why it sits in its lane, in a few words: "2 of 3 parts verified", "Codex asks a question". */
  why: string;
  /** A plan with parts left to run that "/resume <id>" can carry on. */
  resumable?: boolean;
}

const tokensOf = (u?: { inputTokens?: number; outputTokens?: number }) => (u?.inputTokens ?? 0) + (u?.outputTokens ?? 0);

/** Which lane a plan belongs in. `live`: this Ellery is still running it. `asking`: part ids with an open question. */
export function planLane(p: PlanRecord, live: boolean, asking: Set<string>, approving?: Set<string>): { lane: Lane; why: string } {
  const parts = p.subtasks.filter((s) => !s.combine);
  const passed = parts.filter((s) => s.status === 'passed').length;
  if (p.status === 'kept') return { lane: 'done', why: 'kept' };
  if (p.status === 'dropped') return { lane: 'done', why: 'dropped' };
  if (p.status === 'running' && live) {
    const approval = p.subtasks.find((s) => approving?.has(`${p.id}:${s.id}`));
    if (approval) return { lane: 'needs-you', why: `${approval.profile?.harness ?? 'an agent'} needs approval` };
    const q = p.subtasks.find((s) => asking.has(s.id));
    if (q) return { lane: 'needs-you', why: `${q.profile?.harness ?? 'an agent'} asks a question` };
    return { lane: 'running', why: `${passed} of ${parts.length} parts verified so far` };
  }
  if (p.waiting) return { lane: 'needs-you', why: 'waiting for usage to come back' };
  if (p.status === 'running') return { lane: 'needs-you', why: 'stopped when Ellery closed: resume or drop' };
  if (passed) return { lane: 'review', why: `${passed} of ${parts.length} part${parts.length === 1 ? '' : 's'} verified` };
  return { lane: 'done', why: 'nothing passed verify' };
}

export function runLane(r: RunRecord): { lane: Lane; why: string } {
  if (r.status === 'running') return { lane: 'running', why: `${r.profile?.harness ?? 'agent'} is working` };
  if (r.status === 'kept' || r.status === 'dropped') return { lane: 'done', why: r.status };
  if (r.status === 'passed' && r.branch) return { lane: 'review', why: 'verified' };
  if (r.status === 'failed' && r.branch && (r.diff?.files ?? 0) > 0) return { lane: 'review', why: 'verify failed: look before you drop it' };
  return { lane: 'done', why: r.status === 'passed' ? 'done' : r.status };
}

export function planSession(p: PlanRecord, live: boolean, asking: Set<string>, approving?: Set<string>): Session {
  const { lane, why } = planLane(p, live, asking, approving);
  const parts: SessionPart[] = p.subtasks.map((s) => ({
    id: s.id, title: s.title, status: s.status,
    ...(s.profile?.harness ? { harness: s.profile.harness } : {}),
    ...(s.branch ? { branch: s.branch } : {}),
    ...(s.runId ? { runId: s.runId } : {}),
    ...(s.diff ? { files: s.diff.files } : {}),
    tokens: (s.attempts ?? []).reduce((n, a) => n + (a.tokens ?? 0), 0),
    ...(s.note ? { note: s.note.slice(0, 200) } : {}),
    ...(s.combine ? { combine: true } : {}),
  }));
  return {
    id: p.id, kind: 'plan', title: p.request?.split('\n')[0]?.slice(0, 120) || p.text.slice(0, 120), lane, why, status: p.status,
    startedAt: p.startedAt, ...(p.endedAt ? { endedAt: p.endedAt } : {}), parts,
    tokens: tokensOf(p.usage) || parts.reduce((n, s) => n + (s.tokens ?? 0), 0), costUsd: p.usage?.costUsd ?? 0,
    ...(canResume(p, () => live) ? { resumable: true } : {}),
  };
}

export function runSession(r: RunRecord): Session {
  const { lane, why } = runLane(r);
  return {
    id: r.id, kind: 'run', title: (r.title || r.task).split('\n')[0]!.slice(0, 120), lane, why, status: r.status,
    startedAt: r.startedAt, ...(r.endedAt ? { endedAt: r.endedAt } : {}),
    parts: [{ id: r.id, title: r.title || r.task, status: r.status, ...(r.profile?.harness ? { harness: r.profile.harness } : {}), ...(r.branch ? { branch: r.branch } : {}), runId: r.id, ...(r.diff ? { files: r.diff.files } : {}), tokens: tokensOf(r.usage) }],
    tokens: tokensOf(r.usage), costUsd: r.usage?.costUsd ?? 0,
  };
}

/** The newest plans, at most `n`. */
export async function listPlans(repo: string, n = 40): Promise<PlanRecord[]> {
  const dir = join(kaizenDir(repo), 'plans');
  if (!existsSync(dir)) return [];
  const ids = (await readdir(dir)).filter((f) => f.endsWith('.json')).sort().reverse().slice(0, n).map((f) => f.slice(0, -5));
  return (await Promise.all(ids.map((id) => getPlan(repo, id).catch(() => undefined)))).filter((p): p is PlanRecord => Boolean(p));
}

/**
 * Every session, newest first. Runs that belong to a plan show inside their plan, not on their own.
 */
export function sessions(plans: PlanRecord[], runs: RunRecord[], live: (planId: string) => boolean, asking: Set<string>, approving?: Set<string>): Session[] {
  const inPlans = new Set(plans.flatMap((p) => p.subtasks.flatMap((s) => [s.runId, ...(s.attempts ?? []).map((a) => a.runId)]).filter(Boolean) as string[]));
  const out = [
    ...plans.map((p) => planSession(p, live(p.id), asking, approving)),
    ...runs.filter((r) => !inPlans.has(r.id) && !r.planId).map(runSession),
  ];
  return out.sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''));
}

export interface FileChange { path: string; add: number; del: number }

const MAX_PATCH = 400_000;

/** A branch's changes against its base: the files with their line counts, and the patch (cut at 400 kB). */
export async function branchChanges(repo: string, base: string, branch: string): Promise<{ files: FileChange[]; patch: string; cut: boolean }> {
  const range = `${base}...${branch}`;
  const num = await capture('git', ['diff', '--numstat', range], { cwd: repo });
  if (num.code !== 0) throw new Error(`Cannot diff ${branch}: ${num.stderr.trim().split('\n')[0]}`);
  const files = num.stdout.split('\n').filter(Boolean).map((l) => {
    const [a, d, ...p] = l.split('\t');
    return { path: p.join('\t'), add: a === '-' ? 0 : Number(a), del: d === '-' ? 0 : Number(d) };
  });
  const patch = await capture('git', ['diff', range], { cwd: repo });
  const cut = patch.stdout.length > MAX_PATCH;
  return { files, patch: cut ? patch.stdout.slice(0, MAX_PATCH) : patch.stdout, cut };
}
