import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planLane, runLane, sessions } from '../src/core/sessions.js';
import type { PlanRecord } from '../src/core/orchestrate.js';
import type { RunRecord } from '../src/core/types.js';

const part = (id: string, status: string, extra: object = {}) => ({ id, title: id, task: id, status, ...extra }) as any;
const plan = (status: PlanRecord['status'], parts: any[], extra: object = {}) =>
  ({ id: 'plan-1', text: 'Add login', status, startedAt: '2026-12-09T10:00:00Z', subtasks: parts, ...extra }) as unknown as PlanRecord;

test('a live plan is running, or needs you when one of its agents asks', () => {
  const p = plan('running', [part('a', 'passed'), part('b', 'running', { profile: { harness: 'codex' } })]);
  assert.deepEqual(planLane(p, true, new Set()), { lane: 'running', why: '1 of 2 parts verified so far' });
  assert.deepEqual(planLane(p, true, new Set(['b'])), { lane: 'needs-you', why: 'codex asks a question' });
});

test('a plan still marked running but not live needs you; a finished one with passes waits for review', () => {
  assert.equal(planLane(plan('running', [part('a', 'running')]), false, new Set()).lane, 'needs-you');
  assert.deepEqual(planLane(plan('done', [part('a', 'passed'), part('b', 'failed')]), false, new Set()), { lane: 'review', why: '1 of 2 parts verified' });
  assert.equal(planLane(plan('done', [part('a', 'failed')]), false, new Set()).lane, 'done');
  assert.equal(planLane(plan('kept', [part('a', 'kept')]), false, new Set()).lane, 'done');
});

test('runs: verified work waits for review, failed work with changes too', () => {
  const r = (status: string, extra: object = {}) => ({ id: 'run-1', task: 't', status, startedAt: '', ...extra }) as unknown as RunRecord;
  assert.equal(runLane(r('running')).lane, 'running');
  assert.equal(runLane(r('passed', { branch: 'k/1' })).lane, 'review');
  assert.equal(runLane(r('failed', { branch: 'k/1', diff: { files: 2 } })).lane, 'review');
  assert.equal(runLane(r('failed')).lane, 'done');
});

test('runs that belong to a plan are shown inside it, newest session first', () => {
  const p = plan('done', [part('a', 'passed', { runId: 'run-a' })]);
  const runs = [
    { id: 'run-a', task: 'a', status: 'passed', startedAt: '2026-12-09T10:01:00Z' },
    { id: 'run-z', task: 'solo', status: 'running', startedAt: '2026-12-09T11:00:00Z' },
  ] as unknown as RunRecord[];
  const s = sessions([p], runs, () => false, new Set());
  assert.deepEqual(s.map((x) => x.id), ['run-z', 'plan-1']);
  assert.equal(s[1]!.parts[0]!.runId, 'run-a');
});
