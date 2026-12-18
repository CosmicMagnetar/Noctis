export function clamp(x, lo, hi) {
  return Math.min(hi, Math.max(lo, x));
}
export function round(x, places = 0) {
  const f = 10 ** places;
  return Math.round(x * f) / f;
}
