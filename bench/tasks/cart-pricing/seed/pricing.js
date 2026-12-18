import { applyCode } from './discounts.js';
export function total(cart, opts = {}) {
  const subtotal = cart.lines.reduce((s, l) => s + l.priceCents * l.qty, 0);
  return { subtotal, discount: 0, tax: 0, shipping: opts.shipping ?? 0, total: subtotal };
}
