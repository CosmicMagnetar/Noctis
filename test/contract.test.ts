import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseReview, pickJudge, vendorOf } from '../src/core/check.js';
import { doneChecks, parseSubtasks, recoverySystem } from '../src/core/manager.js';
import { subtaskPrompt } from '../src/core/orchestrate.js';

test('every part gets a "done" contract: its own checks, topped up with generic ones', () => {
  const [a] = parseSubtasks([{ id: 'a', prompt: 'p', done: ['The page shows a sign-up form'] }], ['claude'], 5);
  assert.equal(a!.done![0], 'The page shows a sign-up form');
  assert.ok(a!.done!.length >= 3);
  assert.equal(doneChecks({ prompt: 'p', job: 'task' }).length, 3);
  assert.equal(doneChecks({ prompt: 'p', done: Array.from({ length: 12 }, (_, i) => `c${i}`) }).length, 10);
});

test('the reviewer passes work only when every check is met, whatever it says overall', () => {
  const done = ['A form', 'A table'];
  assert.equal(parseReview('{"checks":[{"check":"A form","met":true},{"check":"A table","met":true}],"passed":true,"reason":"ok"}', done).passed, true);
  const one = parseReview('{"checks":[{"check":"A form","met":true},{"check":"A table","met":false}],"passed":true,"reason":"ok"}', done);
  assert.equal(one.passed, false);
  assert.match(one.reason, /A table/);
  assert.equal(parseReview('{"checks":[{"check":"A form","met":true}],"passed":true,"reason":"ok"}', done).checks![1]!.why, 'not graded');
  assert.equal(parseReview('no json here', done).ran, false);
});

test("a check Kai added beyond the request is graded and never fails the part", () => {
  const done = ['A form', 'Extra: positions match an outside site'];
  const verdict = (form: boolean, passed = true) => parseReview(JSON.stringify({ checks: [{ check: done[0], met: form }, { check: done[1], met: false, why: 'blocked' }], passed, reason: 'ok' }), done);
  assert.equal(verdict(true).passed, true);
  assert.equal(verdict(true).checks![1]!.met, false, 'the person still sees that it was not met');
  assert.equal(verdict(false).passed, false, 'a real requirement still fails it');
  assert.doesNotMatch(verdict(false).reason, /outside site/);
  assert.equal(verdict(true, false).passed, false, 'an overall no from the reviewer still counts');
  const topped = doneChecks({ prompt: 'p', done });
  assert.equal(topped.filter((c) => !c.startsWith('Extra:')).length, 3, 'extras do not count towards the three real checks');
  assert.ok(topped.includes(done[1]!));
  assert.match(recoverySystem(['claude'], ''), /retry without that demand/);
  const part = { id: 'a', title: 'A', kind: 'implement' as const, prompt: 'p', done };
  assert.match(subtaskPrompt(part, { request: 'r', text: 't', subtasks: [] }, ''), /leave no test that fails because of it/);
  assert.doesNotMatch(subtaskPrompt({ ...part, done: ['A form'] }, { request: 'r', text: 't', subtasks: [] }, ''), /Extra/);
});

test('the judge comes from another vendor than the worker when there is one', () => {
  const claude = { id: 'claude:opus', label: 'Claude', ask: async () => '' };
  const codex = { id: 'codex', label: 'Codex', ask: async () => '' };
  assert.equal(pickJudge('claude', claude, codex), codex);
  assert.equal(pickJudge('codex', codex, claude), claude);
  assert.equal(pickJudge('opencode', claude, codex), claude);
  assert.equal(vendorOf('hermes'), undefined);
});

test('Kai is told that review parts cannot write files or run the app, when planning and when recovering', () => {
  const rule = /kind plan, review and explain are read-only.*make it kind "implement"/;
  assert.match(recoverySystem(['claude'], ''), rule);
  assert.match(readFileSync('src/core/manager.ts', 'utf8'), /Plan rules: \$\{READ_ONLY_RULE\}/);
});
