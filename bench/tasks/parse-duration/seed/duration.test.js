import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDuration } from './duration.js';
test('parses durations', () => {
  assert.equal(parseDuration('90s'), 90);
  assert.equal(parseDuration('15m'), 900);
  assert.equal(parseDuration('1h30m'), 5400);
  assert.equal(parseDuration('2h 5m 10s'), 7510);
  assert.throws(() => parseDuration(''));
  assert.throws(() => parseDuration('soon'));
  assert.throws(() => parseDuration('5x'));
});
