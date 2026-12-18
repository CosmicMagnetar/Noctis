export async function retry(fn, { tries, delays = [], sleep }) {
  let last;
  for (let i = 0; i < tries; i++) {
    if (i > 0) await sleep(delays[Math.min(i - 1, delays.length - 1)] ?? 0);
    try {
      return await fn();
    } catch (err) {
      last = err;
      if (err && err.retryable === false) throw err;
    }
  }
  throw last;
}
