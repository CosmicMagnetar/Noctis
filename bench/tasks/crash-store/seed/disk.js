/**
 * A disk that can lose power. File contents are strings.
 *
 * What a power cut does:
 * - Contents: everything appended before the file's last sync() is safe. Of what was appended after it, any
 *   first part may survive (none, some or all of it), and what survives of it may be garbage.
 * - Names: creating a file, rename() and remove() happen in the folder, which is safe only after syncFolder().
 *   Of the folder changes made after the last syncFolder(), any first part may survive, in the order they
 *   were made. sync() does not make a file's name safe, and syncFolder() does not make contents safe.
 */
export class Disk {
  #files = new Map(); // name -> { data, synced }
  #safe = new Map(); // the folder as of the last syncFolder()
  #changes = []; // folder changes since then

  #change(apply) {
    apply(this.#files);
    this.#changes.push(apply);
  }
  #file(name) {
    const file = this.#files.get(name);
    if (!file) throw new Error(`no such file: ${name}`);
    return file;
  }
  list() {
    return [...this.#files.keys()];
  }
  /** The contents, or undefined when there is no such file. */
  read(name) {
    return this.#files.get(name)?.data;
  }
  /** Adds to the end of the file, creating it when needed. */
  append(name, text) {
    if (!this.#files.has(name)) {
      const file = { data: '', synced: 0 };
      this.#change((folder) => folder.set(name, file));
    }
    this.#file(name).data += text;
  }
  sync(name) {
    const file = this.#file(name);
    file.synced = file.data.length;
  }
  /** Replaces `to` when it exists. */
  rename(from, to) {
    const file = this.#file(from);
    this.#change((folder) => { folder.delete(from); folder.set(to, file); });
  }
  remove(name) {
    this.#file(name);
    this.#change((folder) => folder.delete(name));
  }
  syncFolder() {
    this.#safe = new Map(this.#files);
    this.#changes = [];
  }
  /** The disk as it may be found after a power cut. `random()` gives numbers from 0 up to 1. */
  afterPowerCut(random = Math.random) {
    const upTo = (n) => Math.floor(random() * (n + 1));
    const folder = new Map(this.#safe);
    for (const apply of this.#changes.slice(0, upTo(this.#changes.length))) apply(folder);
    const found = new Disk();
    for (const [name, file] of folder) {
      let rest = file.data.slice(file.synced);
      rest = rest.slice(0, [0, rest.length, upTo(rest.length)][upTo(2)]);
      if (rest && random() < 0.3) {
        const at = upTo(rest.length - 1);
        rest = rest.slice(0, at) + [...rest.slice(at)].map(() => String.fromCharCode(10 + upTo(110))).join('');
      }
      const data = file.data.slice(0, file.synced) + rest;
      found.#files.set(name, { data, synced: data.length });
    }
    found.syncFolder();
    return found;
  }
}
