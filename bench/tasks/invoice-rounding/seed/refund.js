export function refund(inv, sku, qty) {
  const line = inv.lines.find((l) => l.sku === sku);
  return Math.round(line.total / line.qty) * qty;
}
