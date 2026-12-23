import { Cache } from './cache.js';

export class Catalog {
  constructor(store) {
    this.store = store;
    this.cache = new Cache();
  }
  /** Add a product, or replace the one with the same id. */
  save(product) {
    this.store.put(product);
    this.cache.forget(`category:${product.category}`);
  }
  /** Change some fields of a product. Returns false when there is no such product. */
  update(id, changes) {
    const old = this.store.get(id);
    if (!old) return false;
    Object.assign(old, changes);
    this.cache.forget(`category:${old.category}`);
    return true;
  }
  /** Returns false when there is no such product. */
  remove(id) {
    return this.store.delete(id);
  }
  byCategory(category) {
    return this.cache.remember(`category:${category}`, () => this.store.scan((p) => p.category === category));
  }
  /** Products whose name contains `text`, ignoring case. */
  search(text) {
    return this.cache.remember(`search:${text}`, () => this.store.scan((p) => p.name.toLowerCase().includes(text.toLowerCase())));
  }
  count() {
    return this.cache.remember('count', () => this.store.scan(() => true).length);
  }
}
