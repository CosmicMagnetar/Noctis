import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCart } from './cart.js';
import { total } from './pricing.js';
test('totals with a code', () => {
  const c = createCart();
  c.add('mug', 1200, 2);
  c.add('mug', 1200, 1);
  assert.equal(c.lines.length, 1);
  const t = total(c, { code: 'save10', taxRate: 0.1, shipping: 499 });
  assert.deepEqual(t, { subtotal: 3600, discount: 360, tax: 324, shipping: 499, total: 4063 });
});
