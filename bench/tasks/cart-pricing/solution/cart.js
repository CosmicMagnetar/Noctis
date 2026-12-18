export function createCart() {
  const lines = [];
  return {
    lines,
    add(sku, priceCents, qty = 1) {
      const line = lines.find((l) => l.sku === sku);
      if (line) line.qty += qty;
      else lines.push({ sku, priceCents, qty });
    },
    remove(sku, qty = 1) {
      const i = lines.findIndex((l) => l.sku === sku);
      if (i < 0) return;
      lines[i].qty -= qty;
      if (lines[i].qty <= 0) lines.splice(i, 1);
    },
  };
}
