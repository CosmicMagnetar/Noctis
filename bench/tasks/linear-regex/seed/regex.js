/** Returns { exec(text) }, where exec gives null or { index, groups }. */
export function compile(pattern) {
  return {
    exec(text) {
      const index = text.indexOf(pattern);
      return index < 0 ? null : { index, groups: [pattern] };
    },
  };
}
