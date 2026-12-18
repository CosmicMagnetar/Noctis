export function memoizeAsync(fn) {
  const cache = new Map();
  const m = async (key) => {
    if (cache.has(key)) return cache.get(key);
    const p = fn(key);
    p.then((v) => cache.set(key, v), () => cache.set(key, p));
    return p;
  };
  return m;
}
