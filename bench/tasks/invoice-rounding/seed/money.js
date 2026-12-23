/** `pct` percent of `cents`. */
export function percent(cents, pct) {
  return Math.round((cents * pct) / 100);
}

/** Split `total` in proportion to `weights`. */
export function allocate(total, weights) {
  const sum = weights.reduce((a, b) => a + b, 0);
  return weights.map((w) => Math.round((total * w) / sum));
}
