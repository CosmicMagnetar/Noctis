/** `pct` percent of `cents`, rounded half away from zero. Exact for rates with up to two decimals. */
export function percent(cents, pct) {
  const scaled = cents * Math.round(pct * 100); // hundredths of a percent, so whole numbers throughout
  return Math.sign(scaled) * Math.floor((Math.abs(scaled) + 5000) / 10000) || 0;
}

/** Split `total` in proportion to `weights`: whole cents, summing to exactly `total`. */
export function allocate(total, weights) {
  if (total < 0) return allocate(-total, weights).map((c) => -c || 0);
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum === 0) return weights.length ? allocate(total, weights.map(() => 1)) : [];
  const shares = weights.map((w) => Math.floor((total * w) / sum));
  const rest = weights.map((w, i) => ({ i, r: (total * w) % sum })).sort((a, b) => b.r - a.r || a.i - b.i);
  const left = total - shares.reduce((a, b) => a + b, 0);
  for (let n = 0; n < left; n++) shares[rest[n].i]++;
  return shares;
}
