export function paginate(items, page, size) {
  if (!Number.isInteger(size) || size < 1) throw new Error('size must be a positive integer');
  const totalPages = Math.ceil(items.length / size);
  const p = Math.min(Math.max(1, Math.trunc(page) || 1), Math.max(1, totalPages));
  const start = (p - 1) * size;
  return { items: items.slice(start, start + size), page: p, totalPages, hasNext: p < totalPages, hasPrev: p > 1 };
}
