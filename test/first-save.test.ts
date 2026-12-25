import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { inspectFolder, setUpFolder } from '../src/core/first-save.js';
import { GitMissingError, gitMissing, repoRoot } from '../src/core/git.js';
import { leftOut, prepareFolder, type Question } from '../src/core/open-folder.js';

// Built from pieces so that no scanner takes this file for a leak.
const FAKE_KEY = ['sk', 'ant', 'api03', 'Zq8'.repeat(8)].join('-');
const FAKE_PEM = `-----BEGIN ${'PRIVATE'} KEY-----\n${'QUJD'.repeat(10)}\n`;

function folder(t: TestContext, files: Record<string, string> = {}): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'noctis-first-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const saved = (cwd: string) => git(cwd, 'ls-tree', '-r', '--name-only', 'HEAD').split('\n').sort();

test('an ordinary folder is only looked at until it is set up, then has a first version', async (t) => {
  const dir = folder(t, { 'index.html': '<h1>Hi</h1>', 'notes/a b.txt': 'one' });
  const look = await inspectFolder(dir);
  assert.deepEqual(look, { state: 'setup', root: dir, files: 2, skipped: [] });
  assert.equal(existsSync(join(dir, '.git')), false);
  assert.equal(existsSync(join(dir, '.gitignore')), false);

  assert.equal(await setUpFolder(dir), dir);
  assert.deepEqual(saved(dir), ['.gitignore', 'index.html', 'notes/a b.txt']);
  assert.equal(git(dir, 'status', '--porcelain'), '');
  assert.deepEqual(await inspectFolder(join(dir, 'notes')), { state: 'ready', root: dir });
});

test('an empty folder can be set up', async (t) => {
  const dir = folder(t);
  await setUpFolder(dir);
  assert.deepEqual(saved(dir), ['.gitignore']);
});

test('passwords, keys and rebuilt folders stay out, and ordinary files that look a bit like them stay in', async (t) => {
  const dir = folder(t, {
    '.env': 'A=1', '.env.local': 'A=1', '.env.example': 'A=', 'keys/id_ed25519': 'x', 'cert.pem': 'x',
    'src/config.js': `export const key = "${FAKE_KEY}";`, 'src/[odd] name.txt': FAKE_PEM, 'server.key': 'text key', 'talk.key': 'PK\0\0slides',
    'src/task-list-with-a-very-long-name-2024.js': 'import "./task-list-with-a-very-long-name-2024-helpers.js"; // risk-based', 'node_modules/x/index.js': '1',
  });
  const look = await inspectFolder(dir);
  assert.equal(look.state, 'setup');
  const secret = look.state === 'setup' ? look.skipped.filter((s) => s.why === 'secret').map((s) => s.path).sort() : [];
  assert.deepEqual(secret, ['.env', '.env.local', 'cert.pem', 'keys/id_ed25519', 'server.key', 'src/[odd] name.txt', 'src/config.js']);
  await setUpFolder(dir);
  assert.deepEqual(saved(dir), ['.env.example', '.gitignore', 'src/task-list-with-a-very-long-name-2024.js', 'talk.key']);
  assert.equal(readFileSync(join(dir, '.env'), 'utf8'), 'A=1');
  // The next save by anyone leaves them out too.
  git(dir, 'add', '-A');
  assert.equal(git(dir, 'status', '--porcelain'), '');
});

test('a project with Git but no first version is saved, without what was staged by mistake', async (t) => {
  const dir = folder(t, { 'a.txt': 'a', '.env': 'A=1', '.gitignore': '*.log\n', 'x.log': 'x' });
  git(dir, 'init', '-q');
  git(dir, 'add', '-A');
  assert.equal((await inspectFolder(dir)).state, 'setup');
  await setUpFolder(dir);
  assert.deepEqual(saved(dir), ['.gitignore', 'a.txt']);
  assert.match(readFileSync(join(dir, '.gitignore'), 'utf8'), /^\*\.log\n/);
});

test('a save that fails puts everything back', async (t) => {
  const plain = folder(t, { 'a.txt': 'a', 'sub/.env': 'A=1', 'sub/.gitignore': '!.env\n', '.gitignore': '*.log' });
  await assert.rejects(setUpFolder(plain), /should be left out/);
  assert.equal(existsSync(join(plain, '.git')), false);
  assert.equal(readFileSync(join(plain, '.gitignore'), 'utf8'), '*.log');

  const unborn = folder(t, { 'a.txt': 'a', 'b.txt': 'b', 'sub/.env': 'A=1', 'sub/.gitignore': '!.env\n' });
  git(unborn, 'init', '-q');
  git(unborn, 'add', 'a.txt');
  await assert.rejects(setUpFolder(unborn), /should be left out/);
  assert.equal(git(unborn, 'ls-files'), 'a.txt');
  assert.equal(existsSync(join(unborn, '.gitignore')), false);
});

test('folders that hold more than one project are refused and left alone', async (t) => {
  const home = folder(t, { 'Desktop/a.txt': 'a', 'Desktop/site/index.html': 'x' });
  for (const dir of [home, join(home, 'Desktop'), dirname(home), '/']) assert.equal((await inspectFolder(dir, home)).state, 'refused', dir);
  assert.equal((await inspectFolder(join(home, 'Desktop', 'site'), home)).state, 'setup');
  git(join(home, 'Desktop', 'site'), 'init', '-q');
  const outer = folder(t, { 'one/a.txt': 'a' });
  git(join(outer, 'one'), 'init', '-q');
  const look = await inspectFolder(outer);
  assert.equal(look.state, 'refused');
  await assert.rejects(setUpFolder(outer), /another project inside/);
  assert.equal(existsSync(join(outer, '.git')), false);
  assert.equal((await inspectFolder(join(outer, 'gone'))).state, 'refused');
});

test('a link is saved as a link, and its target is not read', { skip: process.platform === 'win32' }, async (t) => {
  const other = folder(t, { 'private.txt': FAKE_KEY });
  const dir = folder(t, { 'a.txt': 'a' });
  symlinkSync(join(other, 'private.txt'), join(dir, 'link.txt'));
  await setUpFolder(dir);
  assert.equal(git(dir, 'show', 'HEAD:link.txt'), join(other, 'private.txt'));
});

test('missing Git is told apart from a folder without Git', { skip: process.platform === 'win32' }, async (t) => {
  const dir = folder(t, { 'a.txt': 'a' });
  const bin = folder(t);
  const path = process.env.PATH;
  t.after(() => { process.env.PATH = path; });
  process.env.PATH = bin;
  assert.deepEqual(await inspectFolder(dir), { state: 'no-git' });
  await assert.rejects(repoRoot(dir), GitMissingError);
  await assert.rejects(repoRoot(join(dir, 'gone')), /does not exist/);
  // What a Mac without Apple's tools has instead of Git.
  writeFileSync(join(bin, 'git'), '#!/bin/sh\necho "xcode-select: note: No developer tools were found, requesting install." >&2\nexit 1\n');
  chmodSync(join(bin, 'git'), 0o755);
  assert.deepEqual(await inspectFolder(dir), { state: 'no-git' });
  process.env.PATH = path;
  await assert.rejects(repoRoot(dir), /not a git project/);
  assert.equal(gitMissing({ code: 128, stderr: 'fatal: not a git repository' }), false);
});

function person(answers: string[], folders: string[] = []) {
  const seen: Question[] = [];
  let gitAsked = 0;
  return { seen, get gitAsked() { return gitAsked; }, ui: {
    ask: async (q: Question) => { seen.push(q); const i = q.buttons.indexOf(answers.shift()!); assert.notEqual(i, -1, q.buttons.join()); return i; },
    choose: async () => folders.shift(),
    getGit: async () => { gitAsked++; },
  } };
}

test('the person is asked before anything is written, and can choose another folder', async (t) => {
  const one = folder(t, { 'a.txt': 'a', '.env': 'A=1' });
  const two = folder(t, { 'b.txt': 'b' });
  const no = person(['Cancel']);
  assert.equal(await prepareFolder(one, no.ui), undefined);
  assert.match(no.seen[0]!.detail, /1 file .*\.env \(may hold passwords or keys\)/s);
  assert.equal(existsSync(join(one, '.git')), false);

  const other = person(['Choose another folder', 'Set up this folder'], [two]);
  assert.equal(await prepareFolder(one, other.ui), two);
  assert.equal(existsSync(join(one, '.git')), false);
  const ready = person([]);
  assert.equal(await prepareFolder(two, ready.ui), two);
  assert.equal(ready.seen.length, 0, 'a project that is ready opens without a question');
});

test('missing Git offers a way to get it on each system', { skip: process.platform === 'win32' }, async (t) => {
  const dir = folder(t);
  const path = process.env.PATH;
  t.after(() => { process.env.PATH = path; });
  process.env.PATH = folder(t);
  const mac = person(['Install Git', 'Check again', 'Cancel']);
  assert.equal(await prepareFolder(dir, mac.ui, 'darwin'), undefined);
  assert.equal(mac.gitAsked, 1);
  const win = person(['Get Git', 'Cancel']);
  await prepareFolder(dir, win.ui, 'win32');
  assert.equal(win.gitAsked, 1);
  const linux = person(['Check again', 'Cancel']);
  await prepareFolder(dir, linux.ui, 'linux');
  assert.equal(linux.gitAsked, 0);
});

test('a long list of files left out is cut short', () => {
  const skipped = Array.from({ length: 7 }, (_, i) => ({ path: `${i}.pem`, why: 'secret' as const }));
  assert.equal(leftOut(skipped), '0.pem, 1.pem, 2.pem, 3.pem, 4.pem and 2 more (may hold passwords or keys)');
});
