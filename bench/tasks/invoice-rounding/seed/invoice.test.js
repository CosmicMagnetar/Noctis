import assert from 'node:assert/strict';
import { test } from 'node:test';
import { invoice } from './invoice.js';
import { allocate, percent } from './money.js';
import { refund } from './refund.js';

const add = (lines, key) => lines.reduce((n, l) => n + l[key], 0);

test('allocate loses no cent', () => {
  assert.deepEqual(allocate(100, [1, 1, 1]), [34, 33, 33]);
  assert.deepEqual(allocate(5, [3, 7]), [2, 3]);
});

test('percent rounds half away from zero', () => {
  assert.equal(percent(50, 1), 1);
  assert.equal(percent(-50, 1), -1);
});

test('columns add up', () => {
  const inv = invoice([{ sku: 'a', price: 333, qty: 1 }, { sku: 'b', price: 333, qty: 1 }, { sku: 'c', price: 333, qty: 1 }], { discountPct: 10, taxPct: 7.25 });
  for (const key of ['discount', 'tax', 'total']) assert.equal(add(inv.lines, key), inv[key], key);
});

test('refunding unit by unit gives back the line', () => {
  const inv = invoice([{ sku: 'a', price: 100, qty: 3 }], { discountPct: 33 });
  assert.equal(refund(inv, 'a', 1) + refund(inv, 'a', 1) + refund(inv, 'a', 1), inv.lines[0].total);
});
