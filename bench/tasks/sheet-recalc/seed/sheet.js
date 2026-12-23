export class Sheet {
  #cells = new Map();

  set(cell, text) {
    this.#cells.set(cell, text);
  }
  text(cell) {
    return this.#cells.get(cell) ?? '';
  }
  get(cell) {
    const text = this.text(cell);
    return text === '' ? null : Number.isFinite(Number(text)) ? Number(text) : text;
  }
  insertRow(n) {}
  deleteRow(n) {}
  copy(from, to) {}
}
