import { applyCode } from './discounts.js';
export function total(cart, opts = {}) {
  const subtotal = cart.lines.reduce((s, l) => s + l.priceCents * l.qty, 0);
  const discount = applyCode(subtotal, opts.code, cart.lines);
  const net = subtotal - discount;
  const tax = Math.floor(net * (opts.taxRate ?? 0) + 0.5 + 1e-9);
  const shipping = net >= 5000 ? 0 : opts.shipping ?? 0;
  return { subtotal, discount, tax, shipping, total: net + tax + shipping };
}
