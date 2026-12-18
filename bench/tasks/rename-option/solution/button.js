import { resolveTheme } from './theme.js';
export function button(label, opts, warn) {
  const t = resolveTheme(opts, warn);
  return `<button class="btn-${t.color} btn-${t.size}">${label}</button>`;
}
