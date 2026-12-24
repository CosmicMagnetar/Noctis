const LOG = 'store.log';

export class Store {
  #disk;
  #data = {};

  static open(disk) {
    const store = new Store();
    store.#disk = disk;
    for (const line of (disk.read(LOG) ?? '').split('\n')) {
      if (line) store.#apply(JSON.parse(line));
    }
    return store;
  }
  #apply([op, key, value]) {
    if (op === 'set') this.#data[key] = value;
    else delete this.#data[key];
  }
  #write(change) {
    this.#disk.append(LOG, JSON.stringify(change) + '\n');
    this.#apply(change);
  }
  get(key) {
    return this.#data[key];
  }
  keys() {
    return Object.keys(this.#data);
  }
  set(key, value) {
    this.#write(['set', key, value]);
  }
  delete(key) {
    this.#write(['delete', key]);
  }
  batch(changes) {
    for (const change of changes) this.#write(change);
  }
  compact() {
    this.#disk.remove(LOG);
    for (const [key, value] of Object.entries(this.#data)) this.#write(['set', key, value]);
  }
}
