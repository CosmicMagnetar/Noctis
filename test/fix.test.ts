import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fixPrompt, foldFix } from '../src/core/fix.js';
import { createWorktree } from '../src/core/git.js';
import { canResume, getPlan, savePlan, type PlanRecord } from '../src/core/orchestrate.js';
import { planSession } from '../src/core/sessions.js';
import { RunStore } from '../src/core/store.js';
import { isResume, resumeTarget } from '../src/core/turn.js';
import type { RunRecord } from '../src/core/types.js';
import { createHandler } from '../src/daemon/server.js';

const g = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim();

function repo(): string {
  const r = mkdtempSync(join(tmpdir(), 'kz-fix-'));
  g(r, 'init', '-q', '-b', 'main');
  writeFileSync(join(r, '.gitignore'), '.kaizen/\n');
  writeFileSync(join(r, 'a.txt'), 'one\n');
  g(r, 'add', '.');
  g(r, 'commit', '-qm', 'base');
  return r;
}

const record = (r: string, id: string, branch: string, status: RunRecord['status'], cwd: string): RunRecord =>
  ({ id, task: 'add two', kind: 'implement', profile: { harness: 'codex' }, repo: r, cwd, branch, baseBranch: 'main', startedAt: new Date().toISOString(), status }) as RunRecord;

/** A part's run with one commit on its branch, its checkout kept as a finished run leaves it. */
async function partRun(r: string): Promise<RunRecord> {
  const wt = await createWorktree(r, 'run-part');
  writeFileSync(join(wt.path, 'a.txt'), 'one\ntwo\n');
  g(wt.path, 'commit', '-qam', 'part');
  const run = record(r, 'run-part', wt.branch, 'passed', wt.path);
  await new RunStore(r).save(run);
  return run;
}

/** A fix started from the part's branch, as executeRun does with `after: [branch]`. */
async function fixRun(r: string, from: string, status: RunRecord['status']): Promise<RunRecord> {
  const wt = await createWorktree(r, 'run-fix', from);
  writeFileSync(join(wt.path, 'a.txt'), 'one\nTWO\n');
  g(wt.path, 'commit', '-qam', 'fix');
  const run = record(r, 'run-fix', wt.branch, status, wt.path);
  await new RunStore(r).save(run);
  return run;
}

test('the fix prompt names the part, the file and line, and asks to keep the rest', () => {
  const p = fixPrompt({ title: 'Add login', file: 'src/a.ts', line: 12, code: '  return x;  ', text: 'handle null' });
  assert.match(p, /"Add login"/);
  assert.match(p, /File: src\/a\.ts, line 12/);
  assert.match(p, /That line: return x;\n/);
  assert.match(p, /Reviewer: handle null/);
  assert.match(p, /keep the rest/);
  assert.doesNotMatch(fixPrompt({ title: 't', file: 'f', text: 'x' }), /line|That line/);
});

test('a verified fix joins its part: the branch and its checkout move forward, the plan counts it again', async () => {
  const r = repo();
  const part = await partRun(r);
  const plan = { id: 'plan-20261209-1', text: 'p', request: 'p', status: 'done', startedAt: part.startedAt, subtasks: [{ id: 'a', title: 'Add two', task: 'x', status: 'passed', runId: part.id, branch: part.branch, diff: { files: 1, insertions: 1, deletions: 0 } }] } as unknown as PlanRecord;
  await savePlan(r, plan);
  const fix = await fixRun(r, part.branch!, 'passed');
  const fixed = g(r, 'rev-parse', fix.branch!);

  assert.deepEqual(await foldFix(r, { runId: part.id, planId: plan.id, partId: 'a' }, fix.id), { ok: true });
  assert.equal(g(r, 'rev-parse', part.branch!), fixed);
  assert.equal(readFileSync(join(part.cwd, 'a.txt'), 'utf8'), 'one\nTWO\n', "the part's own checkout shows the fix");
  assert.equal(g(part.cwd, 'status', '--porcelain'), '', 'and is clean');
  assert.ok(!existsSync(fix.cwd), "the fix's checkout is gone");
  assert.throws(() => g(r, 'rev-parse', '--verify', '-q', fix.branch!), 'and so is its branch');
  const store = new RunStore(r);
  assert.equal((await store.get(fix.id))?.status, 'kept');
  assert.match((await store.get(fix.id))?.summary ?? '', /Folded into Add two/);
  assert.deepEqual((await getPlan(r, plan.id))?.subtasks[0]?.diff, { files: 1, insertions: 1, deletions: 0 });
});

test('a fix that did not verify stays its own card, and the part is left as it was', async () => {
  const r = repo();
  const part = await partRun(r);
  const before = g(r, 'rev-parse', part.branch!);
  const fix = await fixRun(r, part.branch!, 'failed');
  const out = await foldFix(r, { runId: part.id }, fix.id);
  assert.deepEqual(out, { ok: false, why: 'the fix did not pass verify' });
  assert.equal(g(r, 'rev-parse', part.branch!), before);
  assert.equal((await new RunStore(r).get(fix.id))?.status, 'failed');
});

test('a part whose branch moved after the fix started is not overwritten', async () => {
  const r = repo();
  const part = await partRun(r);
  const fix = await fixRun(r, part.branch!, 'passed');
  writeFileSync(join(part.cwd, 'b.txt'), 'later\n');
  g(part.cwd, 'add', '.');
  g(part.cwd, 'commit', '-qm', 'later');
  const out = await foldFix(r, { runId: part.id }, fix.id);
  assert.equal(out.ok, false);
  assert.match((out as { why: string }).why, /moved since the fix started/);
});

test('/resume plan-…: names one plan; a plan marked running resumes only when no Noctis runs it', () => {
  assert.equal(resumeTarget('/resume plan-20261209-ab'), 'plan-20261209-ab');
  assert.equal(resumeTarget('/resume'), undefined);
  assert.ok(isResume('/resume plan-x1'));
  assert.ok(isResume('continue'));
  assert.ok(!isResume('/resume the thing'));

  const p = (status: string, parts: string[]) => ({ id: 'plan-1', text: 't', request: 't', status, startedAt: '', subtasks: parts.map((s, i) => ({ id: `p${i}`, title: `p${i}`, task: 't', status: s })) }) as unknown as PlanRecord;
  assert.ok(canResume(p('done', ['passed', 'failed'])));
  assert.ok(!canResume(p('done', ['passed'])));
  assert.ok(!canResume(p('kept', ['failed'])));
  assert.ok(!canResume(p('running', ['running'])), 'without knowing what is live, a running plan is left alone');
  assert.ok(canResume(p('running', ['passed', 'running']), () => false));
  assert.ok(!canResume(p('running', ['running']), () => true));

  assert.equal(planSession(p('running', ['passed', 'running']), false, new Set()).resumable, true);
  assert.equal(planSession(p('running', ['running']), true, new Set()).resumable, undefined);
  assert.equal(planSession(p('done', ['passed']), false, new Set()).resumable, undefined);
});

test('POST /api/sessions/:id/fix refuses what cannot take a fix', async () => {
  const old = process.env.KAIZEN_HOME;
  process.env.KAIZEN_HOME = mkdtempSync(join(tmpdir(), 'kz-fixhome-'));
  const r = repo();
  const part = await partRun(r);
  await new RunStore(r).save({ ...part, id: 'run-failed', status: 'failed' });
  const handler = createHandler(r, 'tok');
  const server = createServer((q, s) => void handler(q, s));
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const post = (id: string, body: object) => fetch(`${base}/api/sessions/${id}/fix`, { method: 'POST', headers: { authorization: 'Bearer tok', 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    assert.equal((await post(part.id, { file: 'a.txt', text: '' })).status, 400);
    assert.equal((await post(part.id, { file: '../etc/passwd', text: 'x' })).status, 400);
    assert.equal((await post(part.id, { file: '/abs', text: 'x' })).status, 400);
    assert.equal((await post('run-failed', { file: 'a.txt', text: 'x' })).status, 409);
    assert.equal((await post('run-none', { file: 'a.txt', text: 'x' })).status, 409);
    assert.equal((await post('plan-none', { part: 'a', file: 'a.txt', text: 'x' })).status, 409);
    assert.equal((await fetch(`${base}/api/sessions/${part.id}/fix`, { method: 'POST', body: '{}' })).status, 401);
  } finally {
    server.close();
    if (old === undefined) delete process.env.KAIZEN_HOME;
    else process.env.KAIZEN_HOME = old;
  }
});
