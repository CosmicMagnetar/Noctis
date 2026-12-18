export function uniqueBy(items, key) {
  const get = typeof key === 'function' ? key : (it) => it[key];
  const seen = new Set();
  const out = [];
  for (const it of items) {
    const k = get(it);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(it);
  }
  return out;
}
