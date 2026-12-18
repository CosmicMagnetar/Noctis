import { stats } from './stats.js';
export function main(argv, fs) {
  const names = argv;
  const s = stats(Object.fromEntries(names.map((n) => [n, fs[n]])));
  return `${s.files} files, ${s.lines} lines` + (s.largest ? `, largest ${s.largest}` : '');
}
