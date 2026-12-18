import assert from 'node:assert/strict';
import { test } from 'node:test';
import { splitBill } from '../bill.js';
test('more splits', () => {
  assert.deepEqual(splitBill(1001, 4), [251, 250, 250, 250]);
  assert.deepEqual(splitBill(2, 3), [1, 1, 0]);
  assert.deepEqual(splitBill(0, 2), [0, 0]);
  assert.deepEqual(splitBill(7, 1), [7]);
  assert.throws(() => splitBill(100, 0));
  const r = splitBill(99999, 7);
  assert.equal(r.reduce((a, b) => a + b, 0), 99999);
});
