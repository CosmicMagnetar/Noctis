export class Client {
  constructor(name) {
    this.name = name; // different for every client
    this.notes = {};
    this.edits = []; // not on the server yet
    this.since = 0;
  }
  static load(text) {
    const { name, notes, since } = JSON.parse(text);
    const client = new Client(name);
    client.notes = notes;
    client.since = since;
    return client;
  }
  save() {
    return JSON.stringify({ name: this.name, notes: this.notes, since: this.since });
  }
  set(id, field, value) {
    (this.notes[id] ??= {})[field] = value;
    this.edits.push({ type: 'set', id, field, value });
  }
  add(id, field, value) {
    const note = (this.notes[id] ??= {});
    note[field] = (note[field] || 0) + value;
    this.edits.push({ type: 'add', id, field, value });
  }
  remove(id) {
    delete this.notes[id];
    this.edits.push({ type: 'remove', id });
  }
  /** The note, or undefined. */
  note(id) {
    return this.notes[id];
  }
  /** All notes: { id: { field: value } }. */
  all() {
    return this.notes;
  }
  async sync(send) {
    const answer = JSON.parse(await send(JSON.stringify({ edits: this.edits, since: this.since })));
    Object.assign(this.notes, answer.notes);
    this.since = answer.version;
    this.edits = [];
  }
}
