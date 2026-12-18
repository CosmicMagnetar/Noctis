/**
 * Markdown for the terminal: Kai's replies with headings, lists, quotes, tables, links, inline code
 * and coloured code blocks, as 24-bit ANSI that Ink's <Text> wraps. Small and in-house on purpose:
 * replies are short, and a full Markdown library would be the app's largest dependency.
 * Unfinished input (a reply still streaming, a fence not yet closed) renders without breaking.
 */

export const MD_COLORS = {
  heading: '#96b6ff',
  accent: '#4a7bff',
  code: '#ffc14d',
  dim: '#8a94b8',
  keyword: '#c792ea',
  string: '#a5d6a7',
  number: '#f78c6c',
  comment: '#6b7394',
  fn: '#82aaff',
  add: '#7ee787',
  del: '#ff7b72',
} as const;

const ESC = '\x1b[';
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(';');

export interface Paint {
  fg: (hex: string, s: string) => string;
  bold: (s: string) => string;
  italic: (s: string) => string;
  underline: (s: string) => string;
}

export function painter(color = true): Paint {
  if (!color) return { fg: (_h, s) => s, bold: (s) => s, italic: (s) => s, underline: (s) => s };
  return {
    fg: (hex, s) => (s ? `${ESC}38;2;${rgb(hex)}m${s}${ESC}39m` : s),
    bold: (s) => `${ESC}1m${s}${ESC}22m`,
    italic: (s) => `${ESC}3m${s}${ESC}23m`,
    underline: (s) => `${ESC}4m${s}${ESC}24m`,
  };
}

/** Strip ANSI colour codes, to measure or test what a person reads. */
export const plain = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, '');

/** **bold**, *italic*, `code` and [links](url) inside one line. Code spans are left untouched inside. */
export function inline(text: string, p: Paint): string {
  const parts = text.split(/(`[^`]+`)/g);
  return parts.map((part) => {
    if (/^`[^`]+`$/.test(part)) return p.fg(MD_COLORS.code, part.slice(1, -1));
    return part
      .replace(/\[([^\]]+)\]\((\S+?)\)/g, (_m, t: string, url: string) => `${p.underline(t)} ${p.fg(MD_COLORS.dim, `(${url})`)}`)
      .replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, (_m, a?: string, b?: string) => p.bold(a ?? b ?? ''))
      .replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?!\*)/g, (_m, pre: string, t: string) => pre + p.italic(t))
      .replace(/(^|\W)_([^_\s][^_]*?)_(?=\W|$)/g, (_m, pre: string, t: string) => pre + p.italic(t));
  }).join('');
}

const KEYWORDS = new Set(('const let var function return if else for while do switch case break continue new class extends import from export default '
  + 'async await try catch finally throw typeof instanceof in of interface type enum implements public private protected readonly static '
  + 'def lambda pass yield with as elif not and or is None True False self fn pub mut struct impl use match mod crate '
  + 'func package go defer chan select range true false null undefined this super echo then fi done esac local').split(' '));

/** A rough, language-agnostic colouring: comments, strings, numbers, keywords and calls. Good enough for short snippets. */
export function highlight(line: string, lang: string, p: Paint): string {
  if (/^(diff|patch)$/.test(lang) || (!lang && /^[+-](?![+-])/.test(line))) {
    if (line.startsWith('+')) return p.fg(MD_COLORS.add, line);
    if (line.startsWith('-')) return p.fg(MD_COLORS.del, line);
    if (line.startsWith('@@')) return p.fg(MD_COLORS.fn, line);
    return line;
  }
  const hash = /^(py|python|sh|bash|zsh|shell|yaml|yml|toml|rb|ruby|r)$/.test(lang);
  const re = hash
    ? /(#.*$)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(\b\d[\d_.]*\b)|([A-Za-z_][\w]*)(?=\s*\()|([A-Za-z_][\w]*)/g
    : /(\/\/.*$|\/\*.*?\*\/|<!--.*?-->)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|(\b\d[\d_.]*\b)|([A-Za-z_$][\w$]*)(?=\s*\()|([A-Za-z_$][\w$]*)/g;
  return line.replace(re, (m, comment?: string, str?: string, num?: string, call?: string, word?: string) => {
    if (comment) return p.fg(MD_COLORS.comment, m);
    if (str) return p.fg(MD_COLORS.string, m);
    if (num) return p.fg(MD_COLORS.number, m);
    if (call) return KEYWORDS.has(call) ? p.fg(MD_COLORS.keyword, m) : p.fg(MD_COLORS.fn, m);
    if (word && KEYWORDS.has(word)) return p.fg(MD_COLORS.keyword, m);
    return m;
  });
}

const cells = (row: string) => row.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
const isRule = (row: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(row);

function table(rows: string[], p: Paint): string[] {
  const body = rows.filter((r) => !isRule(r)).map(cells);
  const n = Math.max(...body.map((r) => r.length));
  const width = Array.from({ length: n }, (_, i) => Math.max(...body.map((r) => plain(inline(r[i] ?? '', p)).length)));
  const line = (r: string[], head: boolean) => r.concat(Array(n - r.length).fill('')).map((c, i) => {
    const t = inline(c, p);
    const pad = i < n - 1 ? ' '.repeat(width[i]! - plain(t).length) : '';
    return (head ? p.bold(t) : t) + pad;
  }).join(p.fg(MD_COLORS.dim, ' │ '));
  const out = [line(body[0]!, rows.length > 1 && isRule(rows[1] ?? ''))];
  if (rows.length > 1 && isRule(rows[1] ?? '')) out.push(p.fg(MD_COLORS.dim, width.map((w) => '─'.repeat(w)).join('─┼─')));
  for (const r of body.slice(1)) out.push(line(r, false));
  return out;
}

/** Render a Markdown reply for the terminal. `color: false` gives the same layout without ANSI codes. */
export function renderMarkdown(src: string, opts: { color?: boolean } = {}): string {
  const p = painter(opts.color !== false);
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = line.match(/^\s*(```|~~~)\s*([\w+-]*)/);
    if (fence) {
      const lang = fence[2]!.toLowerCase();
      const code: string[] = [];
      while (++i < lines.length && !lines[i]!.trim().startsWith(fence[1]!)) code.push(lines[i]!);
      out.push(p.fg(MD_COLORS.dim, `╭─ ${lang || 'code'}`));
      for (const c of code) out.push(`${p.fg(MD_COLORS.dim, '│')} ${highlight(c, lang, p)}`);
      out.push(p.fg(MD_COLORS.dim, '╰─'));
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const rows = [line];
      while (i + 1 < lines.length && /^\s*\|.*\|\s*$/.test(lines[i + 1]!)) rows.push(lines[++i]!);
      out.push(...table(rows, p));
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const t = inline(heading[2]!.replace(/\s+#+\s*$/, ''), p);
      out.push(heading[1]!.length <= 2 ? p.bold(p.fg(MD_COLORS.heading, t)) : p.bold(t));
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push(p.fg(MD_COLORS.dim, '─'.repeat(40))); continue; }
    const quote = line.match(/^\s*>\s?(.*)$/);
    if (quote) { out.push(`${p.fg(MD_COLORS.accent, '│')} ${p.italic(inline(quote[1]!, p))}`); continue; }
    const task = line.match(/^(\s*)[-*+]\s+\[([ xX])\]\s+(.*)$/);
    if (task) { out.push(`${task[1]}${task[2] === ' ' ? p.fg(MD_COLORS.dim, '☐') : p.fg(MD_COLORS.add, '☑')} ${inline(task[3]!, p)}`); continue; }
    const bullet = line.match(/^(\s*)[-*+]\s+(.*)$/);
    if (bullet) {
      const depth = Math.floor(bullet[1]!.replace(/\t/g, '  ').length / 2);
      out.push(`${'  '.repeat(depth)}${p.fg(MD_COLORS.accent, depth ? '◦' : '•')} ${inline(bullet[2]!, p)}`);
      continue;
    }
    const num = line.match(/^(\s*)(\d+)[.)]\s+(.*)$/);
    if (num) { out.push(`${num[1]}${p.fg(MD_COLORS.accent, `${num[2]}.`)} ${inline(num[3]!, p)}`); continue; }
    out.push(inline(line, p));
  }
  // Blank lines collapse to one, so a reply never opens big gaps in the scrollback.
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
