export function parseCsv(text) {
  return text.split('\n').map((l, i) => ({ line: i + 1, fields: l.split(',') }));
}
