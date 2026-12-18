function tokens(pointer) {
  if (pointer === '') return [];
  if (!pointer.startsWith('/')) throw new Error(`Invalid JSON pointer: ${pointer}`);
  return pointer.slice(1).split('/').map((t) => t.replace(/~1/g, '/').replace(/~0/g, '~'));
}
const isIndex = (t) => /^(0|[1-9][0-9]*)$/.test(t);
export function get(doc, pointer) {
  let cur = doc;
  for (const t of tokens(pointer)) {
    if (Array.isArray(cur)) {
      if (!isIndex(t)) return undefined;
      cur = cur[Number(t)];
    } else if (cur !== null && typeof cur === 'object' && Object.prototype.hasOwnProperty.call(cur, t)) cur = cur[t];
    else return undefined;
  }
  return cur;
}
function setAt(node, toks, value) {
  if (!toks.length) return value;
  const [t, ...rest] = toks;
  if (Array.isArray(node)) {
    const copy = [...node];
    const i = t === '-' ? copy.length : isIndex(t) ? Number(t) : NaN;
    if (Number.isNaN(i)) throw new Error(`Not an array index: ${t}`);
    copy[i] = setAt(copy[i], rest, value);
    return copy;
  }
  const obj = node !== null && typeof node === 'object' ? { ...node } : {};
  obj[t] = setAt(obj[t], rest, value);
  return obj;
}
export function set(doc, pointer, value) {
  return setAt(doc, tokens(pointer), value);
}
