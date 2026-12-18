import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createStore } from './store.js';
import { runCli } from './cli.js';
test('priorities order the list', () => {
  const s = createStore();
  s.add('b');
  s.add('a', 'high');
  assert.deepEqual(s.list().map((t) => t.title), ['a', 'b']);
  assert.equal(runCli(s, ['add', 'Pay rent', '--priority', 'high']), '[ ] ! Pay rent');
});
