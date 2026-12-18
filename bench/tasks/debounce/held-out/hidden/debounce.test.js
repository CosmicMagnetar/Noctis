import assert from 'node:assert/strict';
import { test } from 'node:test';
import { debounce } from '../debounce.js';
import { fakeClock } from '../clock.js';
test('cancel and flush', () => {
  const c = fakeClock();
  const calls = [];
  const d = debounce((...x) => calls.push(x), 10, c);
  d(1, 2); d.cancel(); c.tick(20);
  assert.deepEqual(calls, []);
  d(3); d.flush();
  assert.deepEqual(calls, [[3]]);
  c.tick(20);
  assert.deepEqual(calls, [[3]], 'a flushed call does not run again');
  d.flush();
  assert.deepEqual(calls, [[3]], 'flush with nothing pending does nothing');
  d(4); c.tick(10); d(5); c.tick(10);
  assert.deepEqual(calls, [[3], [4], [5]]);
});
