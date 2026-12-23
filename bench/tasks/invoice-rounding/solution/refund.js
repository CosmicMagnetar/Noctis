/** What `units` of the line are worth in all, rounded half up. */
const worth = (line, units) => Math.floor((2 * line.total * units + line.qty) / (2 * line.qty));

export function refund(inv, sku, qty) {
  const line = inv.lines.find((l) => l.sku === sku);
  if (!line) throw new Error(`no line for ${sku}`);
  if (!Number.isInteger(qty) || qty <= 0) throw new RangeError('qty must be a positive whole number');
  const before = line.refunded ?? 0;
  if (before + qty > line.qty) throw new RangeError(`only ${line.qty - before} left to refund`);
  line.refunded = before + qty;
  return worth(line, line.refunded) - worth(line, before);
}
