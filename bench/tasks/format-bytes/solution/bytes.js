const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];
export function formatBytes(n) {
  if (!Number.isFinite(n)) throw new Error(`Not a number of bytes: ${n}`);
  const sign = n < 0 ? '-' : '';
  let v = Math.abs(n);
  if (v < 1024) return `${sign}${v} B`;
  let u = 0;
  while (u < UNITS.length - 1 && Math.round(v * 10) / 10 >= 1024) {
    v /= 1024;
    u++;
  }
  const r = Math.round(v * 10) / 10;
  return `${sign}${Number.isInteger(r) ? r : r.toFixed(1)} ${UNITS[u]}`;
}
