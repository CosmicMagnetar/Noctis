export class JobQueue {
  constructor({ concurrency = 1 } = {}) {
    this.concurrency = concurrency;
  }
  get running() {
    return 0;
  }
  get waiting() {
    return 0;
  }
  add(fn, { priority = 0, retries = 0, signal } = {}) {
    return Promise.resolve().then(fn);
  }
  pause() {}
  resume() {}
  onIdle() {
    return Promise.resolve();
  }
}
