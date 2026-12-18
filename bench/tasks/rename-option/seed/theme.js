export function resolveTheme(opts = {}, warn = console.warn) {
  return { colour: opts.colour ?? 'blue', size: opts.size ?? 'md' };
}
