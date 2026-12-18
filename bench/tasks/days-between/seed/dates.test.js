import assert from 'node:assert/strict';
import { test } from 'node:test';
import { daysBetween } from './dates.js';
test('inclusive day count', () => {
  assert.equal(daysBetween('2024-01-01', '2024-01-01'), 1);
  assert.equal(daysBetween('2024-01-01', '2024-01-31'), 31);
});
