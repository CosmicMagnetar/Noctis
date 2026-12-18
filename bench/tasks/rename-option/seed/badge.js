import { resolveTheme } from './theme.js';
export function badge(text, opts, warn) {
  const t = resolveTheme(opts, warn);
  return `<span class="badge-${t.colour}">${text}</span>`;
}
