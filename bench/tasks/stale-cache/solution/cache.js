export class Cache {
  constructor() {
    this.entries = new Map();
  }
  /** The stored answer for `key`, or compute() stored under it. */
  remember(key, compute) {
    if (!this.entries.has(key)) this.entries.set(key, compute());
    return this.entries.get(key);
  }
  forget(key) {
    this.entries.delete(key);
  }
  /** Forget every key that starts with `prefix`. */
  forgetAll(prefix) {
    for (const key of this.entries.keys()) if (key.startsWith(prefix)) this.entries.delete(key);
  }
}
