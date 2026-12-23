import { allocate, percent } from './money.js';

/** lines: [{ sku, price, qty }] */
export function invoice(lines, { discountPct = 0, taxPct = 0 } = {}) {
  const amounts = lines.map((l) => l.price * l.qty);
  const subtotal = amounts.reduce((n, a) => n + a, 0);
  const discount = percent(subtotal, discountPct);
  const discounts = allocate(discount, amounts);
  const tax = percent(subtotal - discount, taxPct);
  const taxes = allocate(tax, amounts.map((a, i) => a - discounts[i]));
  return {
    lines: lines.map(({ sku, qty }, i) => ({ sku, qty, amount: amounts[i], discount: discounts[i], tax: taxes[i], total: amounts[i] - discounts[i] + taxes[i] })),
    subtotal, discount, tax, total: subtotal - discount + tax,
  };
}
