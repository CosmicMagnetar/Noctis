import assert from 'node:assert/strict';
import { test } from 'node:test';
import { debounce } from './debounce.js';
import { fakeClock } from './clock.js';
test('calls once with the last arguments', () => {
  const c = fakeClock();
  const calls = [];
  const d = debounce((x) => calls.push(x), 100, c);
  d(1); c.tick(50); d(2); c.tick(99);
  assert.deepEqual(calls, []);
  c.tick(1);
  assert.deepEqual(calls, [2]);
});
