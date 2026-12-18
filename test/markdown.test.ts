import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { diffPreview, tokenMeter } from '../src/cli/commands.js';
import { fuelLine } from '../src/cli/home.js';
import { highlight, painter, plain, renderMarkdown } from '../src/cli/markdown.js';

const md = (s: string) => renderMarkdown(s, { color: false });

test('markdown: headings, lists, quotes and rules lose their syntax and keep their shape', () => {
  assert.equal(md('# Plan\n\nSome **bold** and *soft* words.'), 'Plan\n\nSome bold and soft words.');
  assert.equal(md('- one\n- two\n  - nested\n1. first'), '• one\n• two\n  ◦ nested\n1. first');
  assert.equal(md('- [ ] todo\n- [x] done'), '☐ todo\n☑ done');
  assert.equal(md('> careful'), '│ careful');
  assert.equal(md('---'), '─'.repeat(40));
  assert.equal(md('see [docs](https://x.dev) and `npm test`'), 'see docs (https://x.dev) and npm test');
  assert.equal(md('a\n\n\n\nb'), 'a\n\nb');
});

test('markdown: snake_case and stars inside code are not formatting', () => {
  assert.equal(md('call read_file_now and `a*b*c`'), 'call read_file_now and a*b*c');
  assert.equal(md('2 * 3 * 4'), '2 * 3 * 4');
});

test('markdown: code blocks get a frame, and an unclosed fence (still streaming) still renders', () => {
  assert.equal(md('```ts\nconst a = 1;\n```'), '╭─ ts\n│ const a = 1;\n╰─');
  assert.equal(md('```\nhalf'), '╭─ code\n│ half\n╰─');
});

test('markdown: tables line up, with a rule under the header', () => {
  assert.equal(md('| Agent | Tokens |\n|---|---|\n| claude | 12k |\n| opencode | 40k |'),
    'Agent    │ Tokens\n─────────┼───────\nclaude   │ 12k\nopencode │ 40k');
});

test('markdown: colour is ANSI that reads the same once stripped', () => {
  const src = '## Done\n\n- **merged** `src/a.ts`\n\n```js\n// note\nconst x = "hi"; f(2);\n```';
  const coloured = renderMarkdown(src);
  assert.match(coloured, /\x1b\[38;2;/);
  assert.equal(plain(coloured), md(src));
  const p = painter();
  assert.match(highlight('const x = "s"; // c', 'ts', p), /\x1b\[38;2;199;146;234mconst/); // keyword
  assert.match(highlight('+added', 'diff', p), /\x1b\[38;2;126;231;135m\+added/);
});

test('token meter: the share of this session\'s tokens that did not come out of Claude', () => {
  assert.equal(tokenMeter({}), '');
  assert.equal(tokenMeter({ claude: 12_000, opencode: 40_000 }), '52k tok · 77% off Claude');
  assert.equal(tokenMeter({ codex: 900 }), '900 tok · 100% off Claude');
});

test('fuel line: only agents near or past a limit, and Claude\'s window', () => {
  const spend = { costUsd: 0, tokens: 0, runs: 0 };
  const line = fuelLine([
    { harness: 'claude', state: 'ok', usedPct: 34, reason: '34% of 5h', spent5h: spend, spent7d: spend },
    { harness: 'codex', state: 'out', usedPct: 100, spent5h: spend, spent7d: spend },
    { harness: 'opencode', state: 'ok', spent5h: spend, spent7d: spend },
  ]);
  assert.equal(line, 'Claude Code 34% (34% of 5h) · Codex out');
});

test('diff preview: the stat line, coloured patch lines, and a pointer to /diff', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'kz-prev-'));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, stdio: 'pipe' });
  git('init', '-q', '-b', 'main'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
  writeFileSync(join(repo, 'a.txt'), 'one\n'); git('add', '-A'); git('commit', '-qm', 'seed');
  git('switch', '-q', '-c', 'r1'); writeFileSync(join(repo, 'a.txt'), 'one\ntwo\n'); git('commit', '-qam', 'c');
  const out = plain(await diffPreview(repo, 'main', 'r1', 16, false));
  assert.match(out, /^╭─ 1 file changed, 1 insertion\(\+\)/);
  assert.match(out, /│ \+two/);
  assert.match(out, /╰─ \/diff for all$/);
  assert.equal(await diffPreview(repo, 'main', 'main', 16, false), '');
});
