export function parseDuration(text) {
  const s = String(text).replace(/\s+/g, '');
  if (!/^(\d+[hms])+$/.test(s)) throw new Error(`Not a duration: ${text}`);
  const unit = { h: 3600, m: 60, s: 1 };
  let total = 0;
  for (const [, n, u] of s.matchAll(/(\d+)([hms])/g)) total += Number(n) * unit[u];
  return total;
}
