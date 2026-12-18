import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { completeMention, diffText, expandMentions, mentionMatches, parseRunTarget, repoFiles, skillsText } from '../src/cli/commands.js';
import { atWord, edit, emptyEditor } from '../src/cli/editor.js';
import { commandCheck } from '../src/core/doctor.js';

const FILES = ['src/cli/home.ts', 'src/cli/editor.ts', 'src/core/bench.ts', 'README.md'];

test('/run @agent: a ready agent is used, an unknown one is reported, no @ means routing', () => {
  const ready = ['claude', 'codex', 'opencode'];
  assert.deepEqual(parseRunTarget('@codex fix the parser', ready), { harness: 'codex', task: 'fix the parser' });
  assert.deepEqual(parseRunTarget('@Claude add a flag', ready), { harness: 'claude', task: 'add a flag' });
  assert.deepEqual(parseRunTarget('@gemni fix it', ready), { task: '@gemni fix it', unknown: 'gemni' });
  assert.deepEqual(parseRunTarget('fix the parser', ready), { task: 'fix the parser' });
});

test('@ mentions: the word under the cursor, completion to the only match or the shared prefix', () => {
  assert.deepEqual(atWord('look at @src/cl', 15), { start: 8, word: 'src/cl' });
  assert.equal(atWord('mail me at a@b.c', 16), undefined);
  assert.equal(atWord('no mention', 10), undefined);
  assert.equal(completeMention('src/cli/ho', FILES), 'src/cli/home.ts');
  assert.equal(completeMention('src/c', FILES), undefined); // nothing longer to add
  assert.equal(completeMention('src/cli/', FILES), undefined); // two matches share nothing more
  assert.equal(completeMention('src', FILES), 'src/c');
  assert.equal(completeMention('bench', FILES), 'src/core/bench.ts'); // anywhere in the path when nothing starts with it
  assert.equal(completeMention('nope', FILES), undefined);
  assert.deepEqual(mentionMatches('src/cli', FILES), ['src/cli/home.ts', 'src/cli/editor.ts']);
});

test('@ mentions: Tab completes the path in the editor instead of switching mode', () => {
  let s = emptyEditor();
  for (const ch of 'see @src/cli/ho') s = edit(s, ch, {})[0];
  const [done, act] = edit(s, '', { tab: true }, [], (w) => completeMention(w, FILES));
  assert.equal(done.text, 'see @src/cli/home.ts');
  assert.equal(done.cursor, done.text.length);
  assert.equal(act.type, 'none');
  // Outside a mention Tab still switches auto / think.
  assert.equal(edit(emptyEditor(), '', { tab: true }, [], () => 'x')[1].type, 'toggle-mode');
});

test('@ mentions: files that exist are listed for the agents, missing ones and emails are not', () => {
  const exists = (p: string) => FILES.includes(p);
  const r = expandMentions('fix @src/core/bench.ts and @nope.ts, mail a@b.com', exists);
  assert.deepEqual(r.files, ['src/core/bench.ts']);
  assert.deepEqual(r.missing, ['nope.ts']);
  assert.match(r.text, /\n\nFiles to look at: src\/core\/bench\.ts$/);
  assert.equal(expandMentions('no files here', exists).text, 'no files here');
});

function gitRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), 'kz-cli-'));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@t');
  git('config', 'user.name', 't');
  writeFileSync(join(repo, 'a.txt'), 'one\n');
  git('add', '-A');
  git('commit', '-qm', 'seed');
  return repo;
}

test('/diff: the latest finished run\'s branch against its base; nothing waiting says so', async () => {
  const repo = gitRepo();
  assert.match(await diffText(repo), /Nothing is waiting/);
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, stdio: 'pipe' });
  git('switch', '-q', '-c', 'kaizen/r1');
  writeFileSync(join(repo, 'a.txt'), 'one\ntwo\n');
  git('commit', '-qam', 'change');
  git('switch', '-q', 'main');
  mkdirSync(join(repo, '.kaizen', 'runs', 'r1'), { recursive: true });
  writeFileSync(join(repo, '.kaizen', 'runs', 'r1', 'run.json'), JSON.stringify({ id: 'r1', task: 't', status: 'passed', branch: 'kaizen/r1', baseBranch: 'main', startedAt: new Date().toISOString() }));
  const out = await diffText(repo, 'r1');
  assert.match(out, /r1 · passed · kaizen\/r1/);
  assert.match(out, /a\.txt \| 1 \+/);
  assert.match(out, /\+two/);
  assert.deepEqual((await repoFiles(repo)).filter((f) => !f.startsWith('.kaizen')), ['a.txt']);
});

test('/skills: an empty store says how to add one; a bad subcommand shows usage', async () => {
  const repo = gitRepo();
  assert.match(await skillsText(repo, []), /No skills in .*\/skills add <folder>/);
  assert.match(await skillsText(repo, ['frob']), /Usage: \/skills/);
  assert.match(await skillsText(repo, ['add']), /Usage: \/skills add/);
});

test('the command check recognizes Noctis and points to the release package', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kz-path-'));
  symlinkSync(join(process.cwd(), 'dist', 'src', 'cli', 'main.js'), join(dir, 'noctis'));
  const old = process.env.PATH;
  try {
    process.env.PATH = dir;
    const c = await commandCheck();
    assert.equal(c.label, 'noctis command');
    assert.equal(c.status, 'good');
    process.env.PATH = mkdtempSync(join(tmpdir(), 'kz-empty-'));
    const none = await commandCheck();
    assert.equal(none.detail, 'not on PATH');
    assert.match(none.fix ?? '', /CLI package/);
  } finally {
    process.env.PATH = old;
  }
});
