export function createLimiter({ capacity, refillPerSecond, now }) {
  let tokens = capacity;
  let last = now();
  const refill = () => {
    const t = now();
    tokens = Math.min(capacity, tokens + ((t - last) / 1000) * refillPerSecond);
    last = t;
  };
  return {
    tryTake(n = 1) {
      refill();
      if (tokens + 1e-9 < n) return false;
      tokens -= n;
      return true;
    },
    waitTime(n = 1) {
      if (n > capacity) return Infinity;
      refill();
      return tokens >= n ? 0 : ((n - tokens) / refillPerSecond) * 1000;
    },
  };
}
