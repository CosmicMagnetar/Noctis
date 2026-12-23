import { LAST_COLUMN, LISTS, cellText, parse, parseCell, rewrite } from './formula.js';

/** An error on its way up through a formula. */
class CellError {
  constructor(code) {
    this.code = code;
  }
}
const fail = (code) => { throw new CellError(code); };
const nameOf = (column, row) => cellText({ column, row });

export class Sheet {
  #cells = new Map(); // name -> { text, formula: { tree, mentions } } or { text, value }
  #values = new Map(); // worked out since the last change; an error is a CellError

  #put(name, text) {
    if (text === '') this.#cells.delete(name);
    else if (text.startsWith('=')) this.#cells.set(name, { text, formula: parse(text) });
    else this.#cells.set(name, { text, value: text.trim() !== '' && Number.isFinite(Number(text)) ? Number(text) : text });
    this.#values.clear();
  }
  set(cell, text) {
    this.#put(cell, text);
  }
  text(cell) {
    return this.#cells.get(cell)?.text ?? '';
  }
  get(cell) {
    this.#workOut(cell);
    const value = this.#values.get(cell);
    return value instanceof CellError ? value.code : value;
  }

  #mentioned(name) {
    const out = [];
    for (const [from, to] of this.#cells.get(name)?.formula?.mentions ?? []) {
      for (let row = from.row; row <= to.row; row++) for (let c = from.column; c <= to.column; c++) out.push(nameOf(c, row));
    }
    return out;
  }
  /** Works out a cell and all it depends on, deepest first, without recursion (Tarjan's way of finding loops). */
  #workOut(start) {
    if (this.#values.has(start)) return;
    const seen = new Map(); // name -> { order, low, open }
    const stack = [];
    const path = [];
    const enter = (name) => {
      const mark = { name, order: seen.size, low: seen.size, open: true, next: this.#mentioned(name), at: 0 };
      seen.set(name, mark);
      stack.push(mark);
      path.push(mark);
    };
    enter(start);
    while (path.length) {
      const mark = path.at(-1);
      if (mark.at < mark.next.length) {
        const next = mark.next[mark.at++];
        if (next === mark.name) mark.loop = true;
        const known = seen.get(next);
        if (known) { if (known.open) mark.low = Math.min(mark.low, known.order); }
        else if (!this.#values.has(next)) enter(next);
        continue;
      }
      path.pop();
      if (path.length) path.at(-1).low = Math.min(path.at(-1).low, mark.low);
      if (mark.low !== mark.order) continue;
      const together = stack.splice(stack.lastIndexOf(mark));
      for (const m of together) {
        m.open = false;
        this.#values.set(m.name, together.length > 1 || m.loop ? new CellError('#CYCLE!') : this.#value(m.name));
      }
    }
  }
  #value(name) {
    const cell = this.#cells.get(name);
    if (!cell) return null;
    if (!cell.formula) return cell.value;
    try {
      return this.#run(cell.formula.tree) ?? 0;
    } catch (err) {
      if (err instanceof CellError) return err;
      throw err;
    }
  }
  #read(name) {
    const value = this.#values.get(name);
    if (value instanceof CellError) throw value;
    return value;
  }
  #number(tree) {
    return number(this.#run(tree));
  }
  /** The value of part of a formula; null is an empty cell. */
  #run(t) {
    switch (t.type) {
      case 'value': return t.value;
      case 'error': return fail(t.error);
      case 'group': return this.#run(t.part);
      case 'cell': return this.#read(nameOf(t.cell.column, t.cell.row));
      case 'minus': return -this.#number(t.part);
      case 'call': return this.#call(t);
      default: {
        const left = this.#run(t.left);
        const right = this.#run(t.right);
        if (t.sign === '&') return joined(left) + joined(right);
        if ('+-*/'.includes(t.sign)) return arithmetic(t.sign, number(left), number(right));
        return compare(t.sign, left, right);
      }
    }
  }
  #call({ name, args }) {
    if (name === 'IF') {
      const condition = this.#run(args[0]);
      if (typeof condition === 'string') fail('#VALUE!');
      return this.#run(args[condition ? 1 : 2]);
    }
    if (!LISTS.includes(name)) fail('#NAME?');
    const numbers = [];
    for (const a of args) {
      if (a.type !== 'range' && a.type !== 'cell') {
        const value = this.#run(a);
        numbers.push(typeof value === 'number' ? value : fail('#VALUE!'));
        continue;
      }
      const [from, to] = a.type === 'cell' ? [a.cell, a.cell] : [a.from, a.to];
      for (let row = from.row; row <= to.row; row++) for (let c = from.column; c <= to.column; c++) {
        const value = this.#read(nameOf(c, row));
        if (typeof value === 'number') numbers.push(value);
      }
    }
    if (name === 'COUNT') return numbers.length;
    if (name === 'SUM') return numbers.reduce((a, b) => a + b, 0);
    return numbers.length ? numbers.reduce((a, b) => Math[name.toLowerCase()](a, b)) : 0;
  }

  /** Puts every cell in its new row (undefined: gone) and moves the references along. */
  #moveRows(place, move) {
    const old = [...this.#cells];
    this.#cells = new Map();
    for (const [name, { text }] of old) {
      const cell = parseCell(name);
      const row = place(cell.row);
      if (row !== undefined) this.#put(nameOf(cell.column, row), text.startsWith('=') ? rewrite(text, move) : text);
    }
    this.#values.clear();
  }
  insertRow(n) {
    const down = (row) => (row >= n ? row + 1 : row);
    this.#moveRows(down, (cells) => cells.map((c) => ({ ...c, row: down(c.row) })));
  }
  deleteRow(n) {
    const up = (row) => (row > n ? row - 1 : row);
    this.#moveRows((row) => (row === n ? undefined : up(row)), ([from, to = from]) => {
      if (from.row === n && to.row === n) return undefined;
      return [{ ...from, row: up(from.row) }, { ...to, row: to.row >= n ? to.row - 1 : to.row }];
    });
  }
  copy(from, to) {
    const text = this.text(from);
    const [a, b] = [parseCell(from), parseCell(to)];
    this.#put(to, !text.startsWith('=') ? text : rewrite(text, (cells) => {
      const moved = cells.map((c) => ({ ...c, column: c.column + (c.columnFixed ? 0 : b.column - a.column), row: c.row + (c.rowFixed ? 0 : b.row - a.row) }));
      return moved.every((c) => c.row >= 1 && c.column >= 1 && c.column <= LAST_COLUMN) ? moved : undefined;
    }));
  }
}

const number = (v) => (v === null ? 0 : typeof v === 'number' ? v : fail('#VALUE!'));
const joined = (v) => (v === null ? '' : typeof v === 'boolean' ? String(v).toUpperCase() : String(v));
function arithmetic(sign, a, b) {
  if (sign === '/' && b === 0) fail('#DIV/0!');
  return sign === '+' ? a + b : sign === '-' ? a - b : sign === '*' ? a * b : a / b;
}
const EMPTY = { number: 0, string: '', boolean: false };
function compare(sign, a, b) {
  const [x, y] = a === null && b === null ? [0, 0] : [a ?? EMPTY[typeof b], b ?? EMPTY[typeof a]];
  if (typeof x !== typeof y) fail('#VALUE!');
  switch (sign) {
    case '=': return x === y;
    case '<>': return x !== y;
    case '<': return x < y;
    case '>': return x > y;
    case '<=': return x <= y;
    default: return x >= y;
  }
}
