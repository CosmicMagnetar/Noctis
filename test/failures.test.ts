import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { parseClaudeLine } from '../src/adapters/claude.js';
import { runCodexApp } from '../src/adapters/codex-app.js';
import { streamLines } from '../src/core/exec.js';
import type { KaizenEvent } from '../src/core/types.js';

/** What happens when a run goes wrong: a clear message, and nothing the agent or the person wrote is lost. */
const MAIN = resolve(process.cwd(), 'dist', 'src', 'cli', 'main.js');
const EDIT = `require('fs').appendFileSync('a.js', '// agent work\\n');`;
const SAY = (o: object) => `console.log(${JSON.stringify(JSON.stringify(o))});`;
const DONE = SAY({ type: 'result', subtype: 'success', result: 'Added a comment.' });

function setup(agent: string, pkg: object | null = { scripts: { test: 'node -e 0' } }) {
  const home = mkdtempSync(join(tmpdir(), 'noctis-fail-'));
  const repo = join(home, 'repo');
  const bin = join(home, 'bin');
  mkdirSync(repo);
  mkdirSync(bin);
  writeFileSync(join(bin, 'claude'), `#!/usr/bin/env node
const a = process.argv.slice(2);
if (a.includes('--help')) { console.log('--effort'); process.exit(0); }
if (a.includes('--version')) { console.log('9.9.9'); process.exit(0); }
if (a[0] === 'auth') { console.log('{"loggedIn":true}'); process.exit(0); }
${agent}
`);
  chmodSync(join(bin, 'claude'), 0o755);
  const env: NodeJS.ProcessEnv = { PATH: [bin, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter), HOME: home, KAIZEN_HOME: join(home, '.kaizen'), OLLAMA_HOST: 'http://127.0.0.1:9', NO_COLOR: '1' };
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, env }).toString().trim();
  git('init', '-qb', 'main'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
  if (pkg) writeFileSync(join(repo, 'package.json'), JSON.stringify(pkg));
  writeFileSync(join(repo, 'a.js'), '// start\n');
  git('add', '-A'); git('commit', '-qm', 'init');
  const args = (...a: string[]) => ['--no-warnings', MAIN, ...a];
  const cli = (...a: string[]) => {
    const r = spawnSync(process.execPath, args(...a), { cwd: repo, env, encoding: 'utf8', timeout: 60_000, input: '' });
    return { code: r.status, text: `${r.stdout}${r.stderr}` };
  };
  const file = (f = 'a.js') => readFileSync(join(repo, f), 'utf8');
  const runId = () => readdirSync(join(repo, '.kaizen', 'runs')).sort().at(-1)!;
  return { repo, env, git, cli, args, file, runId };
}
const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 50)); assert.ok(ok(), 'timed out'); };
const RUN = ['run', 'add a comment', '--harness', 'claude', '--plain'];

test('Ctrl+C mid-run saves the edits, says where, and keep merges them', async () => {
  const p = setup(`${EDIT}${SAY({ type: 'assistant', message: { content: [{ type: 'text', text: 'EDITED' }] } })}setInterval(() => {}, 1000);`);
  const child = spawn(process.execPath, p.args(...RUN), { cwd: p.repo, env: p.env });
  let text = '';
  child.stdout.on('data', (d) => (text += d));
  const exit = new Promise((r) => child.on('exit', r));
  await until(() => text.includes('EDITED'));
  child.kill('SIGINT');
  assert.equal(await exit, 1);
  assert.match(text, /You stopped this run/);
  assert.match(text, /saved on branch kaizen\//);
  assert.equal(p.cli('keep', p.runId()).code, 0);
  assert.match(p.file(), /agent work/);
});

test('a run whose Noctis was killed can still be kept, with its edits', async () => {
  const p = setup(`${EDIT}${SAY({ type: 'assistant', message: { content: [{ type: 'text', text: 'EDITED' }] } })}setTimeout(() => {}, 1500);`);
  const child = spawn(process.execPath, p.args(...RUN), { cwd: p.repo, env: p.env });
  let text = '';
  child.stdout.on('data', (d) => (text += d));
  const exit = new Promise((r) => child.on('exit', r));
  await until(() => text.includes('EDITED'));
  child.kill('SIGKILL');
  await exit;
  assert.match(p.cli('runs').text, /error/);
  assert.equal(p.cli('keep', p.runId()).code, 0);
  assert.match(p.file(), /agent work/);
});

test('a stop that arrives before the agent starts still stops it', async () => {
  const ac = new AbortController();
  ac.abort();
  const started = Date.now();
  await streamLines(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { cwd: process.cwd(), onLine: () => {}, signal: ac.signal });
  assert.ok(Date.now() - started < 10_000);
});

test('an agent at its limit: the message says the work is saved', () => {
  const p = setup(`${EDIT}${SAY({ type: 'result', subtype: 'success', is_error: true, result: "You've hit your limit · resets 10:30pm (Asia/Calcutta)" })}process.exit(1);`);
  const r = p.cli(...RUN);
  assert.equal(r.code, 1);
  assert.match(r.text, /hit its usage limit/);
  assert.match(r.text, /saved on branch kaizen\//);
});

test('unsaved changes: the run says it leaves them out, and keep refuses in plain words', () => {
  const p = setup(EDIT + DONE);
  writeFileSync(join(p.repo, 'a.js'), '// mine\n');
  const r = p.cli(...RUN);
  assert.match(r.text, /uncommitted changes are not part of this run/);
  const kept = p.cli('keep', p.runId());
  assert.equal(kept.code, 1);
  assert.match(kept.text, /unsaved changes in a\.js/i);
  assert.doesNotMatch(kept.text, /user\.name=/);
  assert.equal(p.file(), '// mine\n');
});

test('a keep that conflicts leaves the repo as it was', () => {
  const p = setup(EDIT + DONE);
  p.cli(...RUN);
  writeFileSync(join(p.repo, 'a.js'), '// other\n');
  p.git('commit', '-qam', 'other');
  const kept = p.cli('keep', p.runId());
  assert.equal(kept.code, 1);
  assert.match(kept.text, /conflict.*a\.js/i);
  assert.equal(existsSync(join(p.repo, '.git', 'MERGE_HEAD')), false);
  assert.equal(p.file(), '// other\n');
  assert.match(p.git('branch'), /kaizen\//);
});

test('a repo with no tests: the result says nothing was checked', () => {
  const p = setup(EDIT + DONE, null);
  writeFileSync(join(p.repo, 'readme.txt'), 'x');
  const r = p.cli(...RUN);
  assert.equal(r.code, 0);
  assert.match(r.text, /not checked/);
  assert.doesNotMatch(r.text, /✓ passed/);
});

test('no network: Claude says it is retrying', () => {
  // Recorded from Claude Code 2.1 with the network cut.
  const line = '{"type":"system","subtype":"api_retry","attempt":3,"max_retries":10,"retry_delay_ms":2441,"error_status":null,"error":"unknown"}';
  assert.match(parseClaudeLine(line).events[0]?.text ?? '', /no connection.*3 of 10/i);
});

test('no network: Codex stops with a clear message instead of waiting for ever', async () => {
  const events: KaizenEvent[] = [];
  const bin = resolve('test', 'fixtures', 'offline-codex-app.mjs');
  const res = await runCodexApp(bin, { prompt: 'x', cwd: process.cwd(), profile: { harness: 'codex' }, onEvent: (e: KaizenEvent) => events.push(e) }, 300);
  assert.equal(res.failed, true);
  assert.match(events.filter((e) => e.kind === 'error').map((e) => e.text).join('\n'), /No connection/);
});
