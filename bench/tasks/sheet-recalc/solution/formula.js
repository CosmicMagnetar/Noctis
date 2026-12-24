export const columnNumber = (letters) => [...letters.toUpperCase()].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
export const columnName = (n) => (n > 26 ? String.fromCharCode(64 + Math.floor((n - 1) / 26)) : '') + String.fromCharCode(65 + ((n - 1) % 26));
export const LAST_COLUMN = 702; // ZZ

/** 'b$3' -> { column: 2, row: 3, columnFixed: false, rowFixed: true }, or undefined. */
export function parseCell(text) {
  const m = /^(\$?)([A-Za-z]{1,2})(\$?)([1-9]\d*)$/.exec(text);
  return m ? { column: columnNumber(m[2]), row: Number(m[4]), columnFixed: m[1] === '$', rowFixed: m[3] === '$' } : undefined;
}
export const cellText = (c) => `${c.columnFixed ? '$' : ''}${columnName(c.column)}${c.rowFixed ? '$' : ''}${c.row}`;

const TOKEN = /(\s+)|("[^"]*")|(\d+(?:\.\d+)?|\.\d+)(?![A-Za-z$])|(#REF!)|(\$?[A-Za-z]{1,2}\$?[1-9]\d*(?![A-Za-z0-9$(]))|([A-Za-z]+)(?=\s*\()|(<>|<=|>=|[=<>&+\-*/(),:])/y;
const TYPES = ['space', 'text', 'number', 'ref', 'cell', 'name', 'sign'];

/** The parts of a formula after its '=', or undefined when some of it makes no sense. */
export function tokens(source) {
  const list = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < source.length) {
    const m = TOKEN.exec(source);
    if (!m) return undefined;
    list.push({ type: TYPES[m.slice(1).findIndex((x) => x !== undefined)], text: m[0] });
  }
  return list;
}

/** Rewrites the references of a formula. move(cells) gets one cell, or two for a range, and gives them back moved, or undefined. */
export function rewrite(text, move) {
  const list = tokens(text.slice(1));
  if (!list) return text;
  let out = '=';
  for (let i = 0; i < list.length; i++) {
    if (list[i].type !== 'cell') { out += list[i].text; continue; }
    let colon = i + 1;
    while (list[colon]?.type === 'space') colon++;
    let last = colon + 1;
    while (list[last]?.type === 'space') last++;
    const range = list[colon]?.text === ':' && list[last]?.type === 'cell';
    const places = range ? [i, last] : [i];
    const before = places.map((p) => parseCell(list[p].text));
    const after = move(before);
    if (!after) out += '#REF!';
    else {
      const texts = after.slice(0, before.length).map((c, k) => (c.row === before[k].row && c.column === before[k].column ? list[places[k]].text : cellText(c)));
      out += texts[0] + (range ? list.slice(i + 1, last).map((t) => t.text).join('') + texts[1] : '');
    }
    if (range) i = last;
  }
  return out;
}

const LEVELS = [['=', '<>', '<', '>', '<=', '>='], ['&'], ['+', '-'], ['*', '/']];
export const LISTS = ['SUM', 'MIN', 'MAX', 'COUNT'];

/** A formula as a tree, with the cells and ranges it mentions. A formula that cannot be read gives an error. */
export function parse(text) {
  const mentions = [];
  const list = tokens(text.slice(1))?.filter((t) => t.type !== 'space');
  let i = 0;
  const fail = () => { throw new SyntaxError(); };
  const take = (sign) => (list[i]?.type === 'sign' && list[i].text === sign ? list[i++] : undefined);

  function binary(level) {
    if (level === LEVELS.length) return unary();
    let left = binary(level + 1);
    while (list[i]?.type === 'sign' && LEVELS[level].includes(list[i].text)) left = { type: 'binary', sign: list[i++].text, left, right: binary(level + 1) };
    return left;
  }
  function unary() {
    let minus = 0;
    while (take('-')) minus++;
    let part = primary();
    while (minus--) part = { type: 'minus', part };
    return part;
  }
  function reference() {
    const from = parseCell(list[i++].text);
    let to;
    if (take(':')) {
      if (list[i]?.type !== 'cell') fail();
      to = parseCell(list[i++].text);
    }
    mentions.push([from, to ?? from]);
    return to ? { type: 'range', from, to } : { type: 'cell', cell: from };
  }
  function primary() {
    const t = list[i] ?? fail();
    if (t.type === 'cell') { const r = reference(); return r.type === 'range' ? fail() : r; }
    if (t.type === 'number') { i++; return { type: 'value', value: Number(t.text) }; }
    if (t.type === 'text') { i++; return { type: 'value', value: t.text.slice(1, -1) }; }
    if (t.type === 'ref') { i++; return { type: 'error', error: '#REF!' }; }
    if (t.type === 'name') {
      i++;
      const name = t.text.toUpperCase();
      take('(') ?? fail();
      const args = [];
      if (!take(')')) {
        do args.push(LISTS.includes(name) && list[i]?.type === 'cell' ? argument() : binary(0)); while (take(','));
        take(')') ?? fail();
      }
      if (name === 'IF' ? args.length !== 3 : LISTS.includes(name) && !args.length) fail();
      return { type: 'call', name, args };
    }
    if (take('(')) { const part = binary(0); take(')') ?? fail(); return { type: 'group', part }; }
    return fail();
  }
  function argument() {
    if (list[i + 1]?.text === ':') return reference();
    return binary(0);
  }

  try {
    if (!list) fail();
    const tree = binary(0);
    if (i < list.length) fail();
    return { tree, mentions };
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    return { tree: { type: 'error', error: '#ERROR!' }, mentions: [] };
  }
}
