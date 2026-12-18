import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeIntervals } from './intervals.js';
test('merges', () => {
  assert.deepEqual(mergeIntervals([[1, 3], [2, 6], [8, 10]]), [[1, 6], [8, 10]]);
});
