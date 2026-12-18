export function resolveTheme(opts = {}, warn = console.warn) {
  let color = opts.color;
  if (opts.colour !== undefined) {
    warn('colour is deprecated; use color');
    color ??= opts.colour;
  }
  return { color: color ?? 'blue', size: opts.size ?? 'md' };
}
