import { createHash } from 'node:crypto';

const LOG = 'store.log';
const NEXT = 'store.next';
const sum = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);
/** One change (or batch) is one line with a checksum: it counts as a whole or not at all. */
const record = (changes) => {
  const text = JSON.stringify(changes);
  return `${sum(text)} ${text}\n`;
};

export class Store {
  #disk;
  #data = new Map();

  static open(disk) {
    const store = new Store();
    store.#disk = disk;
    const text = disk.read(LOG);
    let whole = text !== undefined;
    if (whole) {
      const lines = text.split('\n');
      whole = lines.pop() === '';
      for (const line of lines) {
        const body = line.slice(17);
        if (line[16] !== ' ' || sum(body) !== line.slice(0, 16)) {
          whole = false; // the change a power cut interrupted: nothing after it ever finished
          break;
        }
        store.#apply(JSON.parse(body));
      }
    }
    // Never write after a broken line: the new change would be lost with it.
    if (!whole) store.compact();
    const extra = disk.list().filter((name) => name !== LOG);
    for (const name of extra) disk.remove(name);
    if (extra.length) disk.syncFolder();
    return store;
  }
  #apply(changes) {
    for (const [op, key, value] of changes) {
      if (op === 'set') this.#data.set(key, value);
      else this.#data.delete(key);
    }
  }
  get(key) {
    return this.#data.get(key);
  }
  keys() {
    return [...this.#data.keys()];
  }
  set(key, value) {
    this.batch([['set', key, value]]);
  }
  delete(key) {
    this.batch([['delete', key]]);
  }
  batch(changes) {
    const line = record(changes);
    this.#disk.append(LOG, line);
    this.#disk.sync(LOG);
    this.#apply(JSON.parse(line.slice(17)));
  }
  compact() {
    const disk = this.#disk;
    if (disk.list().includes(NEXT)) disk.remove(NEXT);
    disk.append(NEXT, this.#data.size ? record([...this.#data].map(([key, value]) => ['set', key, value])) : '');
    disk.sync(NEXT);
    disk.rename(NEXT, LOG);
    disk.syncFolder();
  }
}
