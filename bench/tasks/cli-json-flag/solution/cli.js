import { stats } from './stats.js';
export function main(argv, fs) {
  const flags = argv.filter((a) => a.startsWith('--json'));
  if (flags.length > 1 || flags.some((f) => f !== '--json')) throw new Error('use --json once, with no value');
  const json = flags.length === 1;
  const names = argv.filter((a) => !a.startsWith('--json'));
  const s = stats(Object.fromEntries(names.map((n) => [n, fs[n]])));
  if (json) return JSON.stringify(s);
  return `${s.files} files, ${s.lines} lines` + (s.largest ? `, largest ${s.largest}` : '');
}
