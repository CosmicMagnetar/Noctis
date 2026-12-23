/** "/a/b/" gives ["a", "b"]: the leading slash and one trailing slash do not count. */
export function segments(path) {
  const inner = path.replace(/^\//, '').replace(/\/$/, '');
  return inner === '' ? [] : inner.split('/');
}

const rank = (part) => (part[0] === '*' ? 2 : part[0] === ':' ? 1 : 0);

/** Sort order of two patterns: at the first segment where they differ in kind, the more exact wins. */
export function moreExact(a, b) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const d = rank(a[i]) - rank(b[i]);
    if (d) return d;
  }
  return 0;
}

/** The parameters when `path` fits the pattern, else undefined. */
export function match(pattern, path) {
  const params = {};
  for (let i = 0; i < pattern.length; i++) {
    const part = pattern[i];
    if (i >= path.length) return undefined;
    if (part[0] === '*') {
      params[part.slice(1)] = path.slice(i).join('/');
      return params;
    }
    if (part[0] === ':') {
      if (path[i] === '') return undefined;
      params[part.slice(1)] = path[i];
    } else if (part !== path[i]) return undefined;
  }
  return pattern.length === path.length ? params : undefined;
}
