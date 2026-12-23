export class ConflictError extends Error {}

export class Db {
  #data = new Map();

  get versions() {
    return this.#data.size;
  }
  begin() {
    const data = this.#data;
    return {
      get: (key) => data.get(key),
      set: (key, value) => void data.set(key, value),
      delete: (key) => void data.delete(key),
      scan: (from, to) => [...data].filter(([k]) => k >= from && k < to),
      savepoint: () => { throw new Error('todo'); },
      rollbackTo: () => { throw new Error('todo'); },
      commit: () => {},
      abort: () => {},
    };
  }
}
