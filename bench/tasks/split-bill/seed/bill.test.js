import assert from 'node:assert/strict';
import { test } from 'node:test';
import { splitBill } from './bill.js';
test('shares add up', () => {
  assert.deepEqual(splitBill(1000, 3), [334, 333, 333]);
  assert.deepEqual(splitBill(900, 3), [300, 300, 300]);
});
