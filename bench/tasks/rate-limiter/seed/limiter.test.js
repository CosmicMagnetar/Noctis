import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLimiter } from './limiter.js';
test('bucket', () => {
  let t = 0;
  const l = createLimiter({ capacity: 2, refillPerSecond: 1, now: () => t });
  assert.equal(l.tryTake(), true);
  assert.equal(l.tryTake(), true);
  assert.equal(l.tryTake(), false);
  t = 1000;
  assert.equal(l.tryTake(), true);
});
