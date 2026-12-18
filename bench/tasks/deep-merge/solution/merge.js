const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
export function mergeDeep(target, source) {
  const out = { ...target };
  for (const k of Object.keys(source)) {
    out[k] = plain(source[k]) && plain(target[k]) ? mergeDeep(target[k], source[k]) : source[k];
  }
  return out;
}
