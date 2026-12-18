import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function inline(s) {
  const codes = [];
  s = s.replace(/`([^`]+)`/g, (_, c) => `\u0000${codes.push(c) - 1}\u0000`);
  s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\*(.+?)\*/g, '<em>$1</em>').replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[i]}</code>`);
}
function markdown(src) {
  const out = [];
  let para = [];
  const flush = () => { if (para.length) out.push(`<p>${inline(para.join(' '))}</p>`); para = []; };
  const lines = esc(src).split('\n');
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith('```')) {
      flush();
      const code = [];
      for (i++; i < lines.length && !lines[i].startsWith('```'); i++) code.push(lines[i]);
      out.push(`<pre><code>${code.join('\n')}</code></pre>`);
    } else if (/^#{1,3} /.test(l)) {
      flush();
      const n = l.match(/^#+/)[0].length;
      out.push(`<h${n}>${inline(l.slice(n + 1).trim())}</h${n}>`);
    } else if (!l.trim()) flush();
    else para.push(l.trim());
  }
  flush();
  return out.join('\n');
}
const page = (title, body) => `<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8"><title>${title}</title></head>\n<body>\n${body}\n</body>\n</html>\n`;

const posts = [];
const dir = 'posts';
for (const f of existsSync(dir) ? readdirSync(dir).filter((x) => x.endsWith('.md')).sort() : []) {
  const raw = readFileSync(join(dir, f), 'utf8').replace(/\r\n/g, '\n');
  const m = raw.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  const meta = Object.fromEntries((m?.[1] ?? '').split('\n').map((l) => l.match(/^(\w+):\s*(.*)$/)).filter(Boolean).map((x) => [x[1], x[2].trim()]));
  if (!m || !meta.title || !/^\d{4}-\d{2}-\d{2}$/.test(meta.date ?? '')) {
    process.stderr.write(`${f}: needs front matter with title and date (YYYY-MM-DD)\n`);
    process.exit(1);
  }
  posts.push({ slug: f.slice(0, -3), title: esc(meta.title), date: meta.date, body: m[2] });
}
rmSync('dist', { recursive: true, force: true });
mkdirSync('dist');
for (const p of posts) writeFileSync(join('dist', `${p.slug}.html`), page(p.title, `<h1>${p.title}</h1>\n<time datetime="${p.date}">${p.date}</time>\n${markdown(p.body)}`));
const items = [...posts].sort((a, b) => b.date.localeCompare(a.date)).map((p) => `<li><a href="${p.slug}.html">${p.title}</a> <time datetime="${p.date}">${p.date}</time></li>`);
writeFileSync(join('dist', 'index.html'), page('Blog', `<h1>Blog</h1>\n<ul>\n${items.join('\n')}\n</ul>`));
