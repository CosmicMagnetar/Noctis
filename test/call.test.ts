import assert from 'node:assert/strict';
import { test } from 'node:test';
import { callNotes, callTurn, parseCall, spokenStatus } from '../src/core/call.js';
import type { Backend } from '../src/core/chat.js';

test('a call answers from the transcript and passes on instructions, never questions', async () => {
  let seen = '';
  const b: Backend = { id: 'x', label: 'x', ask: async (p, o) => { seen = o.system + p; return 'Sure, switching to that file.\nRELAY: Use src/b.ts instead of src/a.ts.'; } };
  const r = await callTurn({ name: 'Codex', part: { title: 'Slugify', status: 'running', prompt: 'fix it' }, events: [{ t: 1, kind: 'tool', text: 'edit src/a.ts' }] }, 'use b.ts instead', [], b);
  assert.deepEqual(r, { text: 'Sure, switching to that file.', relay: 'Use src/b.ts instead of src/a.ts.' });
  assert.match(seen, /You are Codex/);
  assert.match(seen, /did: edit src\/a\.ts/);
  assert.equal(parseCall('Yes.\nRELAY: do it', 'are you using b.ts?').relay, undefined);
  assert.equal(parseCall('RELAY: do it', 'do it').text, 'Got it.');
});

test('notes stay short however long the work has been', () => {
  const events = Array.from({ length: 500 }, (_, i) => ({ t: i, kind: 'log' as const, text: `line ${i} ${'x'.repeat(400)}` }));
  const n = callNotes({ name: 'a', part: { title: 't', status: 'running', prompt: 'p'.repeat(9000) }, events });
  assert.ok(n.length < 6000);
  assert.match(n, /line 499/);
  assert.match(callNotes({ name: 'a' }), /no task right now/);
});

test('spoken status reports current tasks and leaves instructions for the worker', () => {
  const parts = [{ title: 'Build', status: 'running' }, { title: 'Lint', status: 'failed' }];
  assert.equal(spokenStatus('Status update?', parts), 'Of 2 tasks, 1 running, 1 failed.');
  assert.equal(spokenStatus('What are you working on?', parts.slice(0, 1)), 'Build is running.');
  assert.equal(spokenStatus('Status, then change the file', parts), undefined);
  assert.match(spokenStatus('Status', [])!, /no task/);
});
