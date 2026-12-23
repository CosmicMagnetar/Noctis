import { percent } from './money.js';

/** lines: [{ sku, price, qty }] */
export function invoice(lines, { discountPct = 0, taxPct = 0 } = {}) {
  const out = lines.map(({ sku, price, qty }) => {
    const amount = price * qty;
    const discount = percent(amount, discountPct);
    const tax = percent(amount - discount, taxPct);
    return { sku, qty, amount, discount, tax, total: amount - discount + tax };
  });
  const subtotal = out.reduce((n, l) => n + l.amount, 0);
  const discount = percent(subtotal, discountPct);
  const tax = percent(subtotal - discount, taxPct);
  return { lines: out, subtotal, discount, tax, total: subtotal - discount + tax };
}
