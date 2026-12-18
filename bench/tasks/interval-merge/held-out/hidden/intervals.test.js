import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeIntervals } from '../intervals.js';
test('order, touching, containment, purity', () => {
  const input = [[8, 10], [1, 3], [3, 5], [2, 4], [20, 21], [9, 9]];
  assert.deepEqual(mergeIntervals(input), [[1, 5], [8, 10], [20, 21]]);
  assert.deepEqual(input[0], [8, 10]);
  assert.deepEqual(mergeIntervals([[1, 10], [2, 3]]), [[1, 10]]);
  assert.deepEqual(mergeIntervals([]), []);
  assert.deepEqual(mergeIntervals([[-5, -1], [-2, 0]]), [[-5, 0]]);
});
