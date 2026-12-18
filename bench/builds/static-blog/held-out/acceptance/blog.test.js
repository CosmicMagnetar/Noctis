import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = fileURLToPath(new URL('../build.js', import.meta.url));
function site(posts) {
  const dir = mkdtempSync(join(tmpdir(), 'blog-'));
  mkdirSync(join(dir, 'posts'));
  for (const [name, text] of Object.entries(posts)) writeFileSync(join(dir, 'posts', name), text);
  const build = () => spawnSync(process.execPath, [app], { cwd: dir, encoding: 'utf8' });
  return { dir, build, read: (f) => readFileSync(join(dir, 'dist', f), 'utf8') };
}
const flat = (html) => html.replace(/\s+/g, ' ');

test('pages, index order and markdown', () => {
  const s = site({
    'hello-world.md': '---\ntitle: Hello <World>\ndate: 2026-01-02\n---\n# Big idea\n\nSome **bold** and *soft* words,\nwith a [link](https://example.com) and `x < y`.\n\n```\nconst a = "<b>";\n```\n\n## Next\n\nEnd & done.\n',
    'older.md': '---\ntitle: Older post\ndate: 2025-12-30\n---\nJust text.\n',
  });
  assert.equal(s.build().status, 0);
  const post = flat(s.read('hello-world.html'));
  assert.match(post, /<title>Hello &lt;World&gt;<\/title>/);
  assert.match(post, /<h1>Hello &lt;World&gt;<\/h1>/);
  assert.match(post, /<time datetime="2026-01-02">/);
  assert.match(post, /<h1>Big idea<\/h1>/);
  assert.match(post, /<h2>Next<\/h2>/);
  assert.match(post, /<p>Some <strong>bold<\/strong> and <em>soft<\/em> words, with a <a href="https:\/\/example.com">link<\/a> and <code>x &lt; y<\/code>\.<\/p>/);
  assert.match(post, /<pre><code>const a = &quot;&lt;b&gt;&quot;;<\/code><\/pre>/);
  assert.match(post, /<p>End &amp; done\.<\/p>/);
  assert.doesNotMatch(post, /<b>|<World>/);
  const index = flat(s.read('index.html'));
  const a = index.indexOf('href="hello-world.html"');
  const b = index.indexOf('href="older.html"');
  assert.ok(a > 0 && b > a, 'newest first');
  assert.match(index, /<li><a href="older.html">Older post<\/a> <time datetime="2025-12-30">2025-12-30<\/time><\/li>/);
  assert.equal((index.match(/<ul>/g) || []).length, 1);
});

test('rebuilds cleanly and rejects posts without front matter', () => {
  const s = site({ 'a.md': '---\ntitle: A\ndate: 2026-02-01\n---\nA.\n', 'b.md': '---\ntitle: B\ndate: 2026-02-02\n---\nB.\n' });
  assert.equal(s.build().status, 0);
  rmSync(join(s.dir, 'posts', 'b.md'));
  assert.equal(s.build().status, 0);
  assert.ok(!existsSync(join(s.dir, 'dist', 'b.html')), 'no stale pages');
  writeFileSync(join(s.dir, 'posts', 'bad.md'), 'no front matter here\n');
  rmSync(join(s.dir, 'dist'), { recursive: true });
  const r = s.build();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /bad\.md/);
  assert.ok(!existsSync(join(s.dir, 'dist', 'a.html')), 'nothing written on error');
});
