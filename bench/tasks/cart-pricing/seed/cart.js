export function createCart() {
  const lines = [];
  return {
    lines,
    add(sku, priceCents, qty = 1) {
      lines.push({ sku, priceCents, qty });
    },
  };
}
