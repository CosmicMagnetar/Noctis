import { applyEdit, visible } from './notes.js';

export class Client {
  constructor(name) {
    this.name = name; // different for every client
    this.confirmed = new Map(); // what the server last said: id -> note, or null once removed
    this.edits = []; // not confirmed by the server yet
    this.number = 0; // of the last edit; the server uses it to tell a repeat from a new one
    this.since = 0;
    this.busy = Promise.resolve();
  }
  static load(text) {
    const { name, confirmed, edits, number, since } = JSON.parse(text);
    return Object.assign(new Client(name), { confirmed: new Map(confirmed), edits, number, since });
  }
  save() {
    return JSON.stringify({ name: this.name, confirmed: [...this.confirmed], edits: this.edits, number: this.number, since: this.since });
  }
  #edit(edit) {
    this.edits.push(structuredClone({ ...edit, number: ++this.number }));
  }
  set(id, field, value) {
    this.#edit({ type: 'set', id, field, value });
  }
  add(id, field, value) {
    this.#edit({ type: 'add', id, field, value });
  }
  remove(id) {
    this.#edit({ type: 'remove', id });
  }
  /** The note, or undefined. */
  note(id) {
    const all = this.all();
    return Object.hasOwn(all, id) ? all[id] : undefined;
  }
  /** All notes: { id: { field: value } }. */
  all() {
    const notes = new Map(this.confirmed);
    for (const edit of this.edits) applyEdit(notes, edit);
    return visible(notes);
  }
  /** One at a time: a sync that is asked for while another runs starts after it. */
  sync(send) {
    const mine = this.busy.then(() => this.#exchange(send));
    this.busy = mine.catch(() => undefined);
    return mine;
  }
  async #exchange(send) {
    const answer = JSON.parse(await send(JSON.stringify({ client: this.name, edits: this.edits, since: this.since })));
    for (const [id, note] of answer.notes) this.confirmed.set(id, note);
    this.since = answer.version;
    this.edits = this.edits.filter((edit) => edit.number > answer.confirmed); // edits made meanwhile stay
  }
}
