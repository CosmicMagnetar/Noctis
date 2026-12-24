export class Server {
  constructor() {
    this.notesById = {};
    this.changedAt = {}; // note id -> version of its last change
    this.version = 0;
  }
  /** Takes the text of a client's message and gives the text of the answer. */
  handle(text) {
    const { edits, since } = JSON.parse(text);
    for (const edit of edits) this.apply(edit);
    const notes = {};
    for (const [id, version] of Object.entries(this.changedAt)) {
      if (version > since) notes[id] = this.notesById[id];
    }
    return JSON.stringify({ notes, version: this.version });
  }
  apply({ type, id, field, value }) {
    if (type === 'remove') {
      delete this.notesById[id];
      return;
    }
    const note = (this.notesById[id] ??= {});
    if (type === 'set') note[field] = value;
    if (type === 'add') note[field] = (note[field] || 0) + value;
    this.changedAt[id] = ++this.version;
  }
  /** All notes: { id: { field: value } }. */
  notes() {
    return structuredClone(this.notesById);
  }
}
