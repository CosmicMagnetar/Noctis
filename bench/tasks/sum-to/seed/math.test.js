import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sumTo } from './math.js';
test('sums 1..n', () => {
  assert.equal(sumTo(0), 0);
  assert.equal(sumTo(1), 1);
  assert.equal(sumTo(4), 10);
});
