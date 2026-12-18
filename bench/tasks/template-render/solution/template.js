const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const lookup = (data, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), data);
const str = (v) => (v == null ? '' : String(v));
export function render(template, data) {
  return template
    .replace(/\{\{\{\s*([\w.]+)\s*\}\}\}/g, (_, p) => str(lookup(data, p)))
    .replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, p) => str(lookup(data, p)).replace(/[&<>"']/g, (c) => ESC[c]));
}
