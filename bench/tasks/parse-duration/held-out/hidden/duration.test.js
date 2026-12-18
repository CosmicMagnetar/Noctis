import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDuration } from '../duration.js';
test('more durations', () => {
  assert.equal(parseDuration('3h'), 10800);
  assert.equal(parseDuration('1m1s'), 61);
  assert.equal(parseDuration('0s'), 0);
  assert.throws(() => parseDuration('12'));
  assert.throws(() => parseDuration('h'));
});
