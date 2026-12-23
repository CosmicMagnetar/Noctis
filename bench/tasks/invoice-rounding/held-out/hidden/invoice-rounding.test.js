import assert from 'node:assert/strict';
import { test } from 'node:test';
import { invoice } from '../invoice.js';
import { allocate, percent } from '../money.js';
import { refund } from '../refund.js';

const sum = (a) => a.reduce((x, y) => x + y, 0);

test('percent is exact for two-decimal rates', () => {
  assert.equal(percent(3000, 1.15), 35); // 34.5
  assert.equal(percent(10000, 100.5), 10050);
  assert.equal(percent(-3000, 1.15), -35);
  assert.equal(percent(200, 8.25), 17); // 16.5
  assert.equal(percent(999, 0), 0);
});

test('allocate: largest remainder first, ties to the earlier, zero weights, negative totals', () => {
  assert.deepEqual(allocate(10, [1, 1, 4]), [2, 2, 6]);
  assert.deepEqual(allocate(1, [1, 5, 5]), [0, 1, 0]);
  assert.deepEqual(allocate(5, [0, 0]), [3, 2]);
  assert.deepEqual(allocate(-100, [1, 1, 1]), [-34, -33, -33]);
  assert.deepEqual(allocate(0, [2, 3]), [0, 0]);
});

test('many invoices: every column adds up and each line is consistent', () => {
  for (let s = 1; s <= 200; s++) {
    const lines = Array.from({ length: 1 + (s % 5) }, (_, i) => ({ sku: `s${i}`, price: (s * 37 * (i + 3)) % 997, qty: 1 + ((s + i) % 4) }));
    const inv = invoice(lines, { discountPct: (s * 1.25) % 60, taxPct: (s * 0.75) % 25 });
    for (const key of ['discount', 'tax', 'total']) assert.equal(sum(inv.lines.map((l) => l[key])), inv[key], `${key} of ${s}`);
    assert.equal(sum(inv.lines.map((l) => l.amount)), inv.subtotal);
    assert.equal(inv.discount, percent(inv.subtotal, (s * 1.25) % 60));
    for (const l of inv.lines) assert.equal(l.total, l.amount - l.discount + l.tax);
  }
});

test('refunds in any grouping, rounded on the running total', () => {
  const make = () => invoice([{ sku: 'a', price: 100, qty: 3 }, { sku: 'b', price: 10, qty: 1 }], { discountPct: 33 });
  const one = make();
  const total = one.lines[0].total;
  const got = [refund(one, 'a', 1), refund(one, 'a', 1), refund(one, 'a', 1)];
  assert.equal(sum(got), total);
  assert.equal(got[0], Math.floor(total / 3 + 0.5));
  assert.equal(one.lines[0].refunded, 3);
  const two = make();
  assert.equal(refund(two, 'a', 2) + refund(two, 'a', 1), total);
  assert.equal(refund(make(), 'a', 3), total);
});

test('refund refuses too many units, odd quantities and unknown lines, without counting them', () => {
  const inv = invoice([{ sku: 'a', price: 100, qty: 2 }]);
  assert.throws(() => refund(inv, 'a', 3), RangeError);
  for (const qty of [0, -1, 1.5]) assert.throws(() => refund(inv, 'a', qty), RangeError);
  assert.throws(() => refund(inv, 'zz', 1), Error);
  assert.equal(refund(inv, 'a', 2), 200);
  assert.throws(() => refund(inv, 'a', 1), RangeError);
});
