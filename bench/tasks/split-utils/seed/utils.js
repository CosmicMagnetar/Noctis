export function capitalize(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
export function truncate(s, n) {
  return s.length <= n ? s : s.slice(0, Math.max(0, n - 1)) + '…';
}
export function clamp(x, lo, hi) {
  return Math.min(hi, Math.max(lo, x));
}
export function round(x, places = 0) {
  const f = 10 ** places;
  return Math.round(x * f) / f;
}
