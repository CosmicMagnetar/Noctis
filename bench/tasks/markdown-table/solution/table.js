const cell = (v) => (v == null ? '' : String(v).replace(/\|/g, '\\|'));
function pad(s, w, align) {
  const gap = w - s.length;
  if (align === 'right') return ' '.repeat(gap) + s;
  if (align === 'center') return ' '.repeat(Math.floor(gap / 2)) + s + ' '.repeat(Math.ceil(gap / 2));
  return s + ' '.repeat(gap);
}
function rule(w, align) {
  if (align === 'right') return '-'.repeat(w - 1) + ':';
  if (align === 'center') return ':' + '-'.repeat(w - 2) + ':';
  return ':' + '-'.repeat(w - 1);
}
export function table(rows, columns) {
  const head = columns.map((c) => cell(c.title));
  const body = rows.map((r) => columns.map((c) => cell(r[c.key])));
  const widths = columns.map((_, i) => Math.max(3, head[i].length, ...body.map((b) => b[i].length)));
  const line = (cells) => '| ' + cells.join(' | ') + ' |';
  return [
    line(head.map((h, i) => pad(h, widths[i], columns[i].align))),
    line(columns.map((c, i) => rule(widths[i], c.align))),
    ...body.map((b) => line(b.map((v, i) => pad(v, widths[i], columns[i].align)))),
  ].join('\n');
}
