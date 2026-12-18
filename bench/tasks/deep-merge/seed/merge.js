export function mergeDeep(target, source) {
  for (const k of Object.keys(source)) {
    if (typeof source[k] === 'object' && source[k] !== null && typeof target[k] === 'object') mergeDeep(target[k], source[k]);
    else target[k] = source[k];
  }
  return target;
}
