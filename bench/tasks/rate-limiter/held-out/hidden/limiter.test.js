import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLimiter } from '../limiter.js';
test('partial refill, cap, waitTime, all-or-nothing', () => {
  let t = 0;
  const l = createLimiter({ capacity: 4, refillPerSecond: 2, now: () => t });
  assert.equal(l.tryTake(3), true);
  assert.equal(l.tryTake(2), false, 'only one left');
  assert.equal(l.tryTake(1), true, 'a failed take removed nothing');
  assert.equal(l.waitTime(1), 500);
  t = 250;
  assert.equal(l.waitTime(1), 250);
  t = 60000;
  assert.equal(l.tryTake(4), true, 'refills up to capacity');
  assert.equal(l.tryTake(1), false, 'never beyond capacity');
  assert.equal(l.waitTime(5), Infinity);
  t = 61000;
  assert.equal(l.waitTime(2), 0);
});
