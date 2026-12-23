import { Cache } from './cache.js';

export class Catalog {
  constructor(store) {
    this.store = store;
    this.cache = new Cache();
  }
  /** Forget what a change from `before` to `after` can alter (either may be missing). */
  #changed(before, after) {
    for (const p of [before, after]) if (p) this.cache.forget(`category:${p.category}`);
    this.cache.forgetAll('search:');
    this.cache.forget('count');
  }
  /** Add a product, or replace the one with the same id. */
  save(product) {
    const before = this.store.get(product.id);
    const after = structuredClone(product);
    this.store.put(after);
    this.#changed(before, after);
  }
  /** Change some fields of a product. Returns false when there is no such product. */
  update(id, changes) {
    const before = this.store.get(id);
    if (!before) return false;
    const after = { ...before, ...structuredClone(changes) };
    if (after.id !== id) this.store.delete(id);
    const replaced = this.store.get(after.id);
    this.store.put(after);
    this.#changed(before, after);
    if (replaced) this.#changed(replaced);
    return true;
  }
  /** Returns false when there is no such product. */
  remove(id) {
    const before = this.store.get(id);
    if (!this.store.delete(id)) return false;
    this.#changed(before);
    return true;
  }
  byCategory(category) {
    return structuredClone(this.cache.remember(`category:${category}`, () => this.store.scan((p) => p.category === category)));
  }
  /** Products whose name contains `text`, ignoring case. */
  search(text) {
    return structuredClone(this.cache.remember(`search:${text}`, () => this.store.scan((p) => p.name.toLowerCase().includes(text.toLowerCase()))));
  }
  count() {
    return this.cache.remember('count', () => this.store.scan(() => true).length);
  }
}
