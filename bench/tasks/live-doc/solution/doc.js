/**
 * A change is a list of steps through a text: { keep: n }, { insert: 'text' }, { remove: n }.
 * What comes after the last step stays as it is.
 */
const size = (step) => step.keep ?? step.remove ?? step.insert.length;

function add(steps, step) {
  if (!size(step)) return;
  const last = steps.at(-1);
  const kind = Object.keys(step)[0];
  if (last && kind in last) last[kind] += step[kind];
  else steps.push({ ...step });
}
/** Hands out steps in pieces; past the end everything is kept. */
function reader(steps) {
  let i = 0;
  let used = 0;
  return {
    get inserts() { return steps[i]?.insert !== undefined; },
    get done() { return i >= steps.length; },
    get left() { return i < steps.length ? size(steps[i]) - used : Infinity; },
    take(n) {
      if (i >= steps.length) return { keep: n };
      const kind = Object.keys(steps[i])[0];
      const piece = kind === 'insert' ? { insert: steps[i].insert.slice(used, used + n) } : { [kind]: n };
      used += n;
      if (used >= size(steps[i])) { i++; used = 0; }
      return piece;
    },
  };
}
function apply(text, change) {
  let at = 0;
  let out = '';
  for (const s of change) {
    if (s.insert !== undefined) { out += s.insert; continue; }
    if (s.keep) out += text.slice(at, at + s.keep);
    at += size(s);
  }
  return out + text.slice(at);
}
/** The change that takes `change`, made on `text`, back. */
function inverse(change, text) {
  const out = [];
  let at = 0;
  for (const s of change) {
    if (s.insert !== undefined) { add(out, { remove: s.insert.length }); continue; }
    add(out, s.keep ? s : { insert: text.slice(at, at + s.remove) });
    at += size(s);
  }
  return out;
}
/** `change`, made on the same text as `other`, as it must be to come after it. */
function after(change, other, otherFirst) {
  const [c, o] = [reader(change), reader(other)];
  const out = [];
  while (!c.done) {
    if (o.inserts && (otherFirst || !c.inserts)) add(out, { keep: size(o.take(o.left)) });
    else if (c.inserts) add(out, c.take(c.left));
    else {
      const n = Math.min(c.left, o.left);
      const mine = c.take(n);
      if (o.take(n).remove === undefined) add(out, mine);
    }
  }
  return out;
}

/** The server decides the order: what reached it first comes first. */
export class Server {
  #changes = [];

  constructor(text) {
    this.text = text;
  }
  receive({ from, seen, change }) {
    for (const earlier of this.#changes.slice(seen)) change = after(change, earlier, true);
    this.#changes.push(change);
    this.text = apply(this.text, change);
    return { from, change };
  }
}

export class Client {
  #seen = 0; // how many of the server's changes are in the text
  #waiting = []; // own changes the server has not sent back; only the first is on its way
  #undo = []; // the last one fits the text as it is now, each earlier one the text after the one behind it

  constructor(id, text, send) {
    this.id = id;
    this.text = text;
    this.send = send;
  }
  #do(change) {
    this.text = apply(this.text, change);
    this.#waiting.push(change);
    if (this.#waiting.length === 1) this.#sendNext();
  }
  #sendNext() {
    if (this.#waiting.length) this.send({ from: this.id, seen: this.#seen, change: this.#waiting[0] });
  }
  edit(at, remove, insert) {
    const change = [];
    add(change, { keep: at });
    add(change, { insert });
    add(change, { remove });
    this.#undo.push(inverse(change, this.text));
    this.#do(change);
  }
  undo() {
    const change = this.#undo.pop();
    if (change) this.#do(change);
  }
  receive({ from, change }) {
    this.#seen++;
    if (from === this.id) {
      this.#waiting.shift();
      this.#sendNext();
      return;
    }
    this.#waiting = this.#waiting.map((mine) => {
      const moved = after(mine, change, true);
      change = after(change, mine, false);
      return moved;
    });
    this.text = apply(this.text, change);
    for (let i = this.#undo.length - 1; i >= 0; i--) {
      const moved = after(this.#undo[i], change, true);
      change = after(change, this.#undo[i], false);
      this.#undo[i] = moved;
    }
  }
}
