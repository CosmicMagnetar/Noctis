/** Holds the products. `scans` counts full reads, so tests can see whether the cache works. */
export class Store {
  constructor() {
    this.rows = new Map();
    this.scans = 0;
  }
  get(id) {
    return this.rows.get(id);
  }
  put(product) {
    this.rows.set(product.id, product);
  }
  delete(id) {
    return this.rows.delete(id);
  }
  scan(match) {
    this.scans++;
    return [...this.rows.values()].filter(match);
  }
}
