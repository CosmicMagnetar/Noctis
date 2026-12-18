import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createStore } from '../store.js';
import { runCli } from '../cli.js';
test('full ordering, marks, validation', () => {
  const s = createStore();
  runCli(s, ['add', 'Water plants', '--priority', 'low']);
  runCli(s, ['add', 'Read']);
  runCli(s, ['add', 'Pay rent', '--priority', 'high']);
  runCli(s, ['add', 'Call mum', '--priority', 'high']);
  assert.equal(runCli(s, ['list']), '[ ] ! Pay rent\n[ ] ! Call mum\n[ ] Read\n[ ] · Water plants');
  assert.throws(() => s.add('x', 'urgent'));
  assert.equal(s.list().find((t) => t.title === 'Read').priority, 'normal');
});
