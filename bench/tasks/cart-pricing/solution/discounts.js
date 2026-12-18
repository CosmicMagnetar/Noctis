export function applyCode(subtotal, code, items) {
  if (!code) return 0;
  const c = code.toUpperCase();
  if (c === 'SAVE10') return Math.floor(subtotal / 10);
  if (c === 'FIVEOFF') return Math.min(500, subtotal);
  if (c.startsWith('BOGO-')) {
    const sku = c.slice(5);
    const line = items.find((l) => l.sku.toUpperCase() === sku);
    return line ? Math.floor(line.qty / 2) * line.priceCents : 0;
  }
  throw new Error(`Unknown code: ${code}`);
}
