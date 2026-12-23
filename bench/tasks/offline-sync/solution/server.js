import { applyEdit, visible } from './notes.js';

export class Server {
  constructor() {
    this.all = new Map(); // id -> note, or null once removed
    this.changedAt = new Map(); // note id -> version of its last change
    this.version = 0;
    this.last = new Map(); // client -> number of its last edit that took effect
  }
  /** Takes the text of a client's message and gives the text of the answer. */
  handle(text) {
    const { client, edits, since } = JSON.parse(text);
    for (const edit of edits) {
      if (edit.number <= (this.last.get(client) ?? 0)) continue; // here before
      this.last.set(client, edit.number);
      if (applyEdit(this.all, edit)) this.changedAt.set(edit.id, ++this.version);
    }
    const notes = [...this.changedAt].filter(([, version]) => version > since).map(([id]) => [id, this.all.get(id)]);
    return JSON.stringify({ notes, version: this.version, confirmed: this.last.get(client) ?? 0 });
  }
  /** All notes: { id: { field: value } }. */
  notes() {
    return visible(this.all);
  }
}
