export function uniqueBy(items, key) {
  const seen = {};
  for (const it of items) seen[typeof key === 'function' ? key(it) : it[key]] = it;
  return Object.values(seen);
}
