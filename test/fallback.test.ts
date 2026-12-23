import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/core/config.js';
import { runWithFallback } from '../src/core/fallback.js';
import type { HarnessId, Profile, RunRecord } from '../src/core/types.js';

/** A lone run whose agent cannot work here goes to the next agent, unless the person chose the agent. */
const MAIN = resolve(process.cwd(), 'dist', 'src', 'cli', 'main.js');

function project() {
  const home = mkdtempSync(join(tmpdir(), 'noctis-fallback-'));
  const repo = join(home, 'repo');
  const bin = join(home, 'bin');
  mkdirSync(repo);
  mkdirSync(bin);
  const agent = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/usr/bin/env node\nconst a = process.argv.slice(2);\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  agent('codex', `if (a.includes('--version')) { console.log('codex-cli 9.9.9'); process.exit(0); }
if (a[0] === 'login') { console.log('Logged in using ChatGPT'); process.exit(0); }
if (a.includes('--help')) { console.log('--json --sandbox'); process.exit(0); }
if (a[0] === 'exec') { console.log(JSON.stringify({ type: 'turn.failed', error: { message: "The 'gpt-x' model is not supported when using Codex with a ChatGPT account." } })); }
process.exit(1);`);
  agent('claude', `if (a.includes('--version')) { console.log('9.9.9'); process.exit(0); }
if (a.includes('--help')) { console.log('--effort'); process.exit(0); }
if (a[0] === 'auth') { console.log('{"loggedIn":true}'); process.exit(0); }
console.log(JSON.stringify({ type: 'result', subtype: 'success', result: 'No bugs found.' }));`);
  const env: NodeJS.ProcessEnv = { PATH: [bin, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter), HOME: home, KAIZEN_HOME: join(home, '.kaizen'), OLLAMA_HOST: 'http://127.0.0.1:9', NO_COLOR: '1' };
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, env });
  git('init', '-qb', 'main'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
  writeFileSync(join(repo, 'a.js'), '// start\n');
  git('add', '-A'); git('commit', '-qm', 'init');
  return (...args: string[]) => {
    const r = spawnSync(process.execPath, ['--no-warnings', MAIN, ...args], { cwd: repo, env, encoding: 'utf8', timeout: 60_000, input: '' });
    return { code: r.status, text: `${r.stdout}${r.stderr}` };
  };
}

test('run: a review Codex cannot do is finished by Claude, and says so', () => {
  const r = project()('run', 'review a.js for mistakes', '--plain');
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /codex cannot do this.*claude/i);
  assert.match(r.text, /passed .*review via Claude Code/);
});

test('run: an agent the person named is never swapped for another', () => {
  const r = project()('run', 'review a.js for mistakes', '--plain', '--harness', 'codex');
  assert.equal(r.code, 1);
  assert.doesNotMatch(r.text, /via claude/i);
});

const run = (x: Partial<RunRecord>) => ({ id: 'r', status: 'error', ...x }) as RunRecord;
const next = async (left: Set<HarnessId>): Promise<Profile> => {
  const [harness] = left;
  if (!harness) throw new Error('none left');
  return { harness };
};
async function tried(first: RunRecord, extra: object = {}): Promise<HarnessId[]> {
  const used: HarnessId[] = [];
  await runWithFallback({
    profile: { harness: 'codex' }, available: new Set(['codex', 'claude']), config: DEFAULT_CONFIG, next,
    execute: async (p) => { used.push(p.harness); return used.length === 1 ? first : run({ status: 'passed' }); },
    ...extra,
  });
  return used;
}

test('fallback: only when the agent could not work, nothing was changed and nobody said no', async () => {
  assert.deepEqual(await tried(run({ accountUnavailable: true })), ['codex', 'claude']);
  assert.deepEqual(await tried(run({ limitHit: { harness: 'codex', at: 1, text: 'limit' } })), ['codex', 'claude']);
  assert.deepEqual(await tried(run({})), ['codex'], 'an ordinary failure is the answer');
  assert.deepEqual(await tried(run({ status: 'failed' })), ['codex'], 'failed checks are not an unavailable agent');
  assert.deepEqual(await tried(run({ accountUnavailable: true, diff: { files: 1, insertions: 1, deletions: 0 } })), ['codex'], 'its saved edits must not be lost sight of');
  assert.deepEqual(await tried(run({ accountUnavailable: true }), { pinned: true }), ['codex']);
  assert.deepEqual(await tried(run({ accountUnavailable: true }), { approve: async () => false }), ['codex']);
  assert.deepEqual(await tried(run({ accountUnavailable: true }), { available: new Set(['codex']) }), ['codex']);
  assert.deepEqual(await tried(run({ status: 'passed' }), { blocked: async (p: Profile) => p.harness === 'codex' ? 'no model' : undefined }), ['claude'], 'a known problem skips the agent before it starts');
});
