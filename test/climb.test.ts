import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { cheapStart, runAndClimb } from '../src/core/climb.js';
import { DEFAULT_CONFIG, type KaizenConfig } from '../src/core/config.js';
import { orchestrate } from '../src/core/orchestrate.js';
import type { Profile, RunRecord } from '../src/core/types.js';

/** Code work starts on a cheaper model; the strong one takes over when a check fails. */
const MAIN = resolve(process.cwd(), 'dist', 'src', 'cli', 'main.js');
const opus: Profile = { harness: 'claude', model: 'opus', effort: 'medium' };
const checked: KaizenConfig = { ...DEFAULT_CONFIG, verify: 'npm test' };

test('cheap start: only where a check can catch a bad result, and never over a choice the person made', () => {
  assert.deepEqual(cheapStart(opus, 'implement', checked), { ...opus, model: 'sonnet', climbTo: 'opus' });
  assert.equal(cheapStart(opus, 'debug', checked).model, 'sonnet');
  const once = cheapStart(opus, 'debug', checked);
  assert.equal(cheapStart(once, 'debug', checked), once, 'asking twice changes nothing');
  const same = (p: Profile, kind: 'implement' | 'plan' | 'review', c: KaizenConfig, agents?: Parameters<typeof cheapStart>[3]) => assert.deepEqual(cheapStart(p, kind, c, agents), p);
  same(opus, 'plan', checked);
  same({ ...opus, readOnly: true }, 'implement', checked);
  same({ harness: 'codex' }, 'implement', checked);
  same({ ...opus, model: 'haiku' }, 'implement', checked);
  same(opus, 'implement', { ...checked, startCheap: false });
  same(opus, 'implement', { ...checked, profiles: { implement: { model: 'opus' } } });
  same(opus, 'implement', checked, { claude: { model: { default: 'opus' } } });
});

/** A Claude whose Sonnet gets it half right and whose Opus finishes what it finds. */
function project(sonnet: string, verify: string | undefined = 'node check.mjs') {
  const home = mkdtempSync(join(tmpdir(), 'noctis-climb-'));
  const repo = join(home, 'repo');
  const bin = join(home, 'bin');
  mkdirSync(join(repo, '.kaizen'), { recursive: true });
  mkdirSync(bin);
  writeFileSync(join(bin, 'claude'), `#!/usr/bin/env node
const fs = require('node:fs');
const a = process.argv.slice(2);
if (a.includes('--version')) { console.log('9.9.9'); process.exit(0); }
if (a.includes('--help')) { console.log('--effort'); process.exit(0); }
if (a[0] === 'auth') { console.log('{"loggedIn":true}'); process.exit(0); }
const model = a[a.indexOf('--model') + 1];
fs.appendFileSync(${JSON.stringify(join(home, 'models'))}, model + '\\n');
const done = (cost) => console.log(JSON.stringify({ type: 'result', subtype: 'success', result: 'Done.', total_cost_usd: cost, usage: { input_tokens: 10, output_tokens: 5 } }));
if (model === 'sonnet') { ${sonnet} }
else { fs.writeFileSync('second.txt', fs.existsSync('first.txt') ? 'built on it' : 'from scratch'); done(0.5); }
`);
  chmodSync(join(bin, 'claude'), 0o755);
  const env: NodeJS.ProcessEnv = { PATH: [bin, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter), HOME: home, KAIZEN_HOME: join(home, '.kaizen'), OLLAMA_HOST: 'http://127.0.0.1:9', NO_COLOR: '1' };
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, env, encoding: 'utf8' });
  git('init', '-qb', 'main'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
  writeFileSync(join(repo, '.gitignore'), '.kaizen/\n');
  writeFileSync(join(repo, 'check.mjs'), "import fs from 'node:fs';\nprocess.exit(fs.existsSync('second.txt') ? 0 : 1);\n");
  writeFileSync(join(repo, '.kaizen', 'config.json'), JSON.stringify(verify ? { verify } : {}));
  git('add', '-A'); git('commit', '-qm', 'init');
  const noctis = (...args: string[]) => {
    const r = spawnSync(process.execPath, ['--no-warnings', MAIN, ...args], { cwd: repo, env, encoding: 'utf8', timeout: 60_000, input: '' });
    return { code: r.status, text: `${r.stdout}${r.stderr}` };
  };
  return { repo, git, noctis, models: () => readFileSync(join(home, 'models'), 'utf8').trim().split('\n') };
}
const HALF = "fs.writeFileSync('first.txt', 'half'); done(0.1);";
const id = (text: string) => text.match(/\d{8}-\d{6}-[a-z0-9]+/)![0];

test('run: when Sonnet fails the tests, Opus carries on from its work, and keep merges both', () => {
  const p = project(HALF);
  const r = p.noctis('run', 'add a second file', '--plain');
  assert.equal(r.code, 0, r.text);
  assert.deepEqual(p.models(), ['sonnet', 'opus']);
  assert.match(r.text, /sonnet did not pass.*\$0\.1.*opus/i);
  assert.match(r.text, /2 files/, 'the summary counts both tries');
  assert.equal(p.git('branch', '--list', 'kaizen/*').trim().split('\n').length, 1, 'the first try leaves no branch behind');
  assert.equal(p.noctis('keep', id(r.text)).code, 0);
  assert.equal(readFileSync(join(p.repo, 'second.txt'), 'utf8'), 'built on it');
  assert.equal(readFileSync(join(p.repo, 'first.txt'), 'utf8'), 'half');
});

test('run: a second try that refuses and changes nothing is no pass when the tests never failed', async () => {
  const first = (over: object) => ({ id: 'one', status: 'failed', branch: 'b', diff: { files: 1 }, verify: { command: 'npm test', passed: true, tail: '' }, usage: { costUsd: 0.4 }, ...over }) as unknown as RunRecord;
  const seen = async (one: RunRecord, maxBudgetUsd?: number) => {
    const calls: Array<{ continues?: boolean; maxBudgetUsd?: number }> = [];
    await runAndClimb({ repo: '/nowhere', task: 't', profile: { ...opus, model: 'sonnet', climbTo: 'opus' }, maxBudgetUsd, execute: async (_, more) => { calls.push(more); return calls.length === 1 ? one : { ...one, id: 'two', status: 'error', branch: undefined, diff: undefined } as RunRecord; } });
    return calls;
  };
  assert.equal((await seen(first({})))[1]!.continues, false, 'work was left undone: the refusal check stays on');
  assert.equal((await seen(first({ verify: { command: 'npm test', passed: false, tail: 'x' } })))[1]!.continues, true, 'the tests decide');
  assert.ok(Math.abs((await seen(first({}), 1))[1]!.maxBudgetUsd! - 0.6) < 1e-9, 'the second try gets what is left');
  assert.equal((await seen(first({}), 0.4)).length, 1, 'nothing left: no second try');
});

test('run: a Sonnet result that passes is the end of it', () => {
  const p = project("fs.writeFileSync('second.txt', 'ok'); done(0.1);");
  assert.equal(p.noctis('run', 'add a second file', '--plain').code, 0);
  assert.deepEqual(p.models(), ['sonnet']);
});

test('run: a named model stays, and without a test command the strong model does it', () => {
  const named = project(HALF);
  assert.equal(named.noctis('run', 'add a second file', '--plain', '--model', 'sonnet').code, 1);
  assert.deepEqual(named.models(), ['sonnet']);
  const unchecked = project(HALF, '');
  unchecked.noctis('run', 'add a second file', '--plain');
  assert.deepEqual(unchecked.models(), ['opus']);
});

test('plan: a retry that finds the work already complete is judged by the review, not by a word in its summary', async () => {
  const p = project("fs.writeFileSync('second.txt', 'ok'); done(0.1);");
  const bin = join(p.repo, '..', 'bin');
  writeFileSync(join(bin, 'claude'), readFileSync(join(bin, 'claude'), 'utf8').replace(/else \{ fs\.writeFileSync.*\n/, "else console.log(JSON.stringify({ type: 'result', subtype: 'success', result: 'Changed nothing: the work is complete. A prompt about deleting my scratch file was refused.' }));\n"));
  const verdict = (passed: boolean) => JSON.stringify({ checks: [{ met: passed }, { met: passed }, { met: passed }], passed, reason: passed ? 'complete' : 'looks unfinished' });
  let reviews = 0;
  const brain = { id: 'stub', label: 'stub', ask: async (_: string, o: { system: string }) => /skeptical reviewer/.test(o.system) ? verdict(++reviews > 1) : JSON.stringify({ action: 'retry', prompt: 'finish it', note: 'again' }) };
  const path = process.env.PATH;
  process.env.PATH = [bin, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter);
  try {
    const plan = await orchestrate({
      repo: p.repo, request: 'add a file', text: 'One part.', memory: '', brain, config: { ...checked, verify: 'node check.mjs', manager: { retries: 1 } },
      available: new Set(['claude']), learner: null, subtasks: [{ id: 'a', title: 'a', kind: 'implement', prompt: 'add a second file' }],
    });
    assert.equal(plan.subtasks[0]!.attempts?.length, 2);
    assert.equal(plan.subtasks[0]!.status, 'passed', plan.subtasks[0]!.note);
    assert.equal(reviews, 2, 'the review still decides');
  } finally { process.env.PATH = path; }
});
