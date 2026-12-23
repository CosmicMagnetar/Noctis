/** "/a/b/" gives ["a", "b"]. */
export function segments(path) {
  return path.split('/').filter(Boolean);
}
