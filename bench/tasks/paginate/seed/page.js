export function paginate(items, page, size) {
  const totalPages = Math.floor(items.length / size) + 1;
  const start = (page - 1) * size;
  return { items: items.slice(start, start + size), page, totalPages, hasNext: page < totalPages, hasPrev: page > 1 };
}
