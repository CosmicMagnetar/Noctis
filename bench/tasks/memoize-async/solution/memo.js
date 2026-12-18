export function memoizeAsync(fn) {
  const cache = new Map();
  const m = (key) => {
    if (cache.has(key)) return cache.get(key);
    const p = Promise.resolve().then(() => fn(key));
    cache.set(key, p);
    p.catch(() => { if (cache.get(key) === p) cache.delete(key); });
    return p;
  };
  m.clear = (key) => (key === undefined ? cache.clear() : cache.delete(key));
  return m;
}
