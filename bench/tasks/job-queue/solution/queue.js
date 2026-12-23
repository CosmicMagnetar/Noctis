export class JobQueue {
  #running = 0;
  #waiting = [];
  #paused = false;
  #idle = [];

  constructor({ concurrency = 1 } = {}) {
    this.concurrency = concurrency;
  }
  get running() {
    return this.#running;
  }
  get waiting() {
    return this.#waiting.length;
  }
  add(fn, { priority = 0, retries = 0, signal } = {}) {
    if (signal?.aborted) return Promise.reject(signal.reason);
    return new Promise((resolve, reject) => {
      const job = { fn, priority, retries, signal, resolve, reject };
      job.abort = () => {
        this.#waiting.splice(this.#waiting.indexOf(job), 1);
        reject(signal.reason);
        this.#settle();
      };
      signal?.addEventListener('abort', job.abort, { once: true });
      const at = this.#waiting.findIndex((w) => w.priority < priority);
      this.#waiting.splice(at < 0 ? this.#waiting.length : at, 0, job);
      this.#next();
    });
  }
  pause() {
    this.#paused = true;
  }
  resume() {
    this.#paused = false;
    this.#next();
  }
  onIdle() {
    return new Promise((resolve) => {
      this.#idle.push(resolve);
      this.#settle();
    });
  }
  #settle() {
    if (this.#running || this.#waiting.length) return;
    for (const done of this.#idle.splice(0)) done();
  }
  #next() {
    while (!this.#paused && this.#running < this.concurrency && this.#waiting.length) {
      const job = this.#waiting.shift();
      job.signal?.removeEventListener('abort', job.abort);
      this.#running++;
      void this.#run(job).finally(() => {
        this.#running--;
        this.#next();
        this.#settle();
      });
    }
  }
  async #run({ fn, retries, signal, resolve, reject }) {
    for (let left = retries; ; left--) {
      try {
        return resolve(await fn());
      } catch (err) {
        if (signal?.aborted) return reject(signal.reason);
        if (left <= 0) return reject(err);
      }
    }
  }
}
