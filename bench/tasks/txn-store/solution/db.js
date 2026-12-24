export class ConflictError extends Error {}

const byKey = ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0);

export class Db {
  #data = new Map(); // key -> versions, oldest first: { at, value } or { at, gone: true }
  #now = 0;
  #open = new Map(); // transaction -> the moment it began

  get versions() {
    let n = 0;
    for (const list of this.#data.values()) n += list.length;
    return n;
  }
  #seen(key, at) {
    return this.#data.get(key)?.findLast((v) => v.at <= at);
  }
  #newest(key) {
    return this.#data.get(key)?.at(-1).at ?? 0;
  }
  #end(tx) {
    this.#open.delete(tx);
    const moments = [...new Set(this.#open.values())];
    for (const [key, list] of this.#data) {
      const newest = list.at(-1);
      const keep = new Set([newest, ...moments.map((m) => list.findLast((v) => v.at <= m))]);
      const left = list.filter((v) => keep.has(v));
      // A delete mark is needed only while someone began before it: they may have read the key.
      while (left[0]?.gone && moments.every((m) => m >= left[0].at)) left.shift();
      if (left.length) this.#data.set(key, left);
      else this.#data.delete(key);
    }
  }
  begin() {
    const tx = {};
    const start = this.#now;
    this.#open.set(tx, start);
    let writes = new Map(); // key -> { value } or { gone: true }
    const reads = new Set();
    const ranges = [];
    let points = [];
    const live = () => { if (!this.#open.has(tx)) throw new Error('This transaction has ended.'); };
    const write = (key, change) => { live(); writes.set(key, change); };

    return Object.assign(tx, {
      get: (key) => {
        live();
        if (!writes.has(key)) reads.add(key);
        return structuredClone((writes.get(key) ?? this.#seen(key, start))?.value);
      },
      set: (key, value) => write(key, { value: structuredClone(value) }),
      delete: (key) => write(key, { gone: true }),
      scan: (from, to) => {
        live();
        ranges.push([from, to]);
        const keys = new Set([...this.#data.keys(), ...writes.keys()].filter((k) => k >= from && k < to));
        return [...keys].map((k) => [k, writes.get(k) ?? this.#seen(k, start)])
          .filter(([, v]) => v && !v.gone).map(([k, v]) => [k, structuredClone(v.value)]).sort(byKey);
      },
      savepoint: () => {
        live();
        const point = { writes: new Map(writes) };
        points.push(point);
        return point;
      },
      rollbackTo: (point) => {
        live();
        const at = points.indexOf(point);
        if (at < 0) throw new Error('This savepoint is no longer valid.');
        points = points.slice(0, at + 1);
        writes = new Map(point.writes);
      },
      commit: () => {
        live();
        const changed = (key) => this.#newest(key) > start;
        const stale = writes.size > 0 && ([...reads].some(changed) || [...this.#data.keys()].some((k) => changed(k) && ranges.some(([from, to]) => k >= from && k < to)));
        if (!stale && writes.size) {
          const at = ++this.#now;
          for (const [key, change] of writes) this.#data.set(key, [...(this.#data.get(key) ?? []), { at, ...change }]);
        }
        this.#end(tx);
        if (stale) throw new ConflictError('Something this transaction read has changed.');
      },
      abort: () => { live(); this.#end(tx); },
    });
  }
}
