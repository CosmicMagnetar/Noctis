const copy = (value) => (value === undefined ? undefined : structuredClone(value));

/** Equal as JSON data: the order of an object's keys does not matter. */
function same(a, b) {
  if (Object.is(a, b) || a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && same(a[k], b[k]));
}

export class Builder {
  #rules = new Map();
  #inputs = new Map();
  #kept = new Map(); // rule -> { value, used } of its last run that finished
  #running = 0; // builds in progress
  #now = new Map(); // rule -> promise of its value, while any build is running
  #waits = new Map(); // rule -> how often it waits for each other rule right now

  rule(name, fn) {
    this.#rules.set(name, fn);
    this.#kept.delete(name);
  }
  setInput(name, value) {
    if (this.#running) throw new Error('Inputs cannot change while a build is running.');
    this.#inputs.set(name, copy(value));
  }
  async build(name) {
    this.#running++;
    try {
      return copy(await this.#get(name));
    } finally {
      if (!--this.#running) this.#now.clear();
    }
  }
  /** The rules from `from` to `to`, each waiting for the next, if there is such a chain. */
  #chain(from, to, seen = new Set()) {
    if (from === to) return [from];
    seen.add(from);
    for (const next of this.#waits.get(from)?.keys() ?? []) {
      const rest = seen.has(next) ? undefined : this.#chain(next, to, seen);
      if (rest) return [from, ...rest];
    }
    return undefined;
  }
  /** `rule` waits for `other`, unless that closes a circle. */
  async #need(rule, other) {
    const circle = this.#chain(other, rule);
    if (circle) throw new Error(`cycle: ${[rule, ...circle].join(' -> ')}`);
    const waits = this.#waits.get(rule) ?? new Map();
    this.#waits.set(rule, waits);
    waits.set(other, (waits.get(other) ?? 0) + 1);
    try {
      return await this.#get(other);
    } finally {
      if (waits.get(other) === 1) waits.delete(other);
      else waits.set(other, waits.get(other) - 1);
    }
  }
  #get(name) {
    if (!this.#now.has(name)) {
      const value = this.#update(name);
      value.catch(() => undefined); // whoever asked hears about it
      this.#now.set(name, value);
    }
    return this.#now.get(name);
  }
  async #update(name) {
    const fn = this.#rules.get(name);
    if (!fn) throw new Error(`unknown rule: ${name}`);
    await undefined; // so that #now holds this before anything it needs is asked for
    const kept = this.#kept.get(name);
    if (kept && !(await this.#changed(name, kept.used))) return kept.value;

    this.#kept.delete(name);
    const used = [];
    const value = copy(await fn({
      need: async (other) => {
        const use = { rule: other, failed: true };
        used.push(use);
        use.value = await this.#need(name, other);
        use.failed = false;
        return copy(use.value);
      },
      input: (key) => {
        const value = this.#inputs.get(key);
        used.push({ input: key, value });
        return copy(value);
      },
    }));
    this.#kept.set(name, { value, used });
    return value;
  }
  async #changed(name, used) {
    for (const use of used) {
      if (use.failed) return true;
      if ('input' in use) {
        if (!same(this.#inputs.get(use.input), use.value)) return true;
        continue;
      }
      try {
        if (!same(await this.#need(name, use.rule), use.value)) return true;
      } catch {
        return true; // the rule itself decides what a failure means
      }
    }
    return false;
  }
}
