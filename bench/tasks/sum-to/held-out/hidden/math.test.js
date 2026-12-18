import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sumTo } from '../math.js';
test('larger n', () => {
  assert.equal(sumTo(10), 55);
  assert.equal(sumTo(100), 5050);
});
