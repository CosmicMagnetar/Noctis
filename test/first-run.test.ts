import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { test } from 'node:test';

/** What a new person sees in their first five minutes, run as they run it. */
const MAIN = resolve(process.cwd(), 'dist', 'src', 'cli', 'main.js');
const STAND_INS = resolve(process.cwd(), 'test', 'fixtures', 'bin');

function person(extra: Record<string, string> = {}) {
  const home = mkdtempSync(join(tmpdir(), 'noctis-first-'));
  const repo = join(home, 'repo');
  mkdirSync(repo);
  const env: NodeJS.ProcessEnv = {
    PATH: [STAND_INS, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter),
    HOME: home, KAIZEN_HOME: join(home, '.kaizen'), OLLAMA_HOST: 'http://127.0.0.1:9', NO_COLOR: '1', ...extra,
  };
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, env });
  git('init', '-q'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }));
  writeFileSync(join(repo, 'slug.js'), "export const slug = (s) => s.toLowerCase().replace(' ', '-');\n");
  git('add', '-A'); git('commit', '-qm', 'init');
  const cli = (...args: string[]) => {
    const r = spawnSync(process.execPath, ['--no-warnings', MAIN, ...args], { cwd: repo, env, encoding: 'utf8', timeout: 60_000, input: '' });
    return { code: r.status, text: `${r.stdout}${r.stderr}` };
  };
  return Object.assign(cli, { git: (...a: string[]) => git(...a).toString().trim() });
}

test('signed out: ask fails, so a script does not take it for an answer', () => {
  const r = person({ STAND_IN_SIGNED_OUT: '1' })('ask', 'hello');
  assert.match(r.text, /sign-in/);
  assert.equal(r.code, 1);
});

test('signed out: run stops before starting an agent and says how to sign in', () => {
  const r = person({ STAND_IN_SIGNED_OUT: '1' })('run', 'fix slug');
  assert.equal(r.code, 1);
  assert.match(r.text, /Open Claude Code and run \/login/);
  assert.doesNotMatch(r.text, /agent did not finish/);
});

test('an unknown face for Kai is an error with the choices, not silence', () => {
  const r = person()('kai', 'hi');
  assert.equal(r.code, 1);
  assert.match(r.text, /no "hi" face/);
  assert.match(r.text, /noctis ask "hi"/);
});

test('the first run only names the command the installer creates', () => {
  const cli = person();
  for (const args of [['setup'], ['doctor'], ['run', 'fix slug'], ['runs'], ['devices'], ['mods'], ['automations'], ['drafts']]) {
    const { text } = cli(...args);
    assert.doesNotMatch(text, /\bEllery\b/, `${args[0]} shows the old name`);
    assert.doesNotMatch(text, /\b(ellery|kaizen) (keep|drop|to start|pair|trust|run|setup|serve|mods|automations|drafts|detect)\b/, `${args[0]} names a command that is not installed`);
  }
});

test('no source string tells people to type an old command name', () => {
  const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? (e.name === 'vendor' ? [] : walk(join(d, e.name))) : [join(d, e.name)]);
  const bad = [...walk('src'), ...walk('ui'), ...walk('mods'), ...walk('skills')].filter((f) => /\.(ts|tsx|js|html|md|json)$/.test(f)).flatMap((f) => readFileSync(f, 'utf8').split('\n')
    .map((l, i) => ({ l, at: `${f}:${i + 1}` })).filter(({ l }) => /\b(ellery|kaizen) (keep|drop|to start|pair|trust|serve|setup|detect|mods|drafts|link|share|runs|devices)\b/.test(l)).map(({ at }) => at));
  assert.deepEqual(bad, []);
});

test('a run leaves nothing of Noctis in git status, and signs its commits with one name', () => {
  const cli = person();
  const first = cli('run', 'fix slug', '--harness', 'claude');
  assert.equal(first.code, 0, first.text);
  assert.equal(cli.git('status', '--porcelain', '-uall'), '');
  const id = first.text.match(/noctis keep (\S+)/)![1]!;
  assert.equal(cli('keep', id).code, 0);
  const log = cli.git('log', '--format=%an <%ae> %s');
  assert.match(log, /^Noctis <noctis@localhost> noctis: /m);
  assert.doesNotMatch(log, /ellery|kaizen(@|:)/i);
  // Noctis's own files must not count as the person's uncommitted changes.
  assert.doesNotMatch(cli('run', 'fix slug', '--harness', 'claude', '--in-place').text, /uncommitted changes/);
});

test('no git project, or one with no commits: plain words and the command that fixes it', () => {
  const home = mkdtempSync(join(tmpdir(), 'noctis-nogit-'));
  const env = { PATH: [STAND_INS, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter), HOME: home, KAIZEN_HOME: join(home, '.kaizen'), OLLAMA_HOST: 'http://127.0.0.1:9', NO_COLOR: '1' };
  const run = () => spawnSync(process.execPath, ['--no-warnings', MAIN, 'run', 'fix slug', '--harness', 'claude'], { cwd: home, env, encoding: 'utf8', timeout: 60_000, input: '' });
  const outside = run();
  assert.equal(outside.status, 1);
  assert.match(outside.stderr, /not a git project.*git init/i);
  execFileSync('git', ['init', '-q'], { cwd: home, env });
  const empty = run();
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /no commits yet.*git commit/i);
  assert.doesNotMatch(outside.stderr + empty.stderr, /rev-parse/);
});

test('the desktop app has what a Linux .deb needs: a homepage and a maintainer', () => {
  const app = JSON.parse(readFileSync('app/package.json', 'utf8')) as { homepage?: string; build: { linux: { maintainer?: string } } };
  assert.match(app.homepage ?? '', /^https:\/\//);
  assert.ok(app.build.linux.maintainer);
});
