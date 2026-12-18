import assert from 'node:assert/strict';
import { test } from 'node:test';
import { daysBetween } from '../dates.js';
test('leap years, order, DST', () => {
  assert.equal(daysBetween('2024-02-28', '2024-03-01'), 3);
  assert.equal(daysBetween('2023-02-28', '2023-03-01'), 2);
  assert.equal(daysBetween('2024-03-09', '2024-03-11'), 3);
  assert.equal(daysBetween('2024-12-31', '2025-01-01'), 2);
  assert.equal(daysBetween('2024-01-02', '2024-01-01'), 0);
});
