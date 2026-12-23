import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { claudeBackend } from '../src/core/chat.js';
import { onPlan, planEnv } from '../src/core/claude-login.js';
import { inDesktopApp } from '../src/core/exec.js';

const PLAN = { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty' };

function executable(path: string, body = '#!/bin/sh\n'): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
  chmodSync(path, 0o755);
  return path;
}

/** A Claude that reports this sign-in, and answers any prompt with the key it was given. */
function claude(status: object): string {
  return executable(join(mkdtempSync(join(tmpdir(), 'noctis-login-')), 'claude'), `#!/usr/bin/env node
if (process.argv[2] === 'auth') console.log(${JSON.stringify(JSON.stringify(status))});
else console.log(JSON.stringify({ type: 'result', result: 'key: ' + (process.env.ANTHROPIC_API_KEY ?? 'none') }));
`);
}

test('a key in the shell does not replace the plan, unless the person chooses it', async () => {
  const env = { PATH: process.env.PATH, ANTHROPIC_API_KEY: 'test-key' };
  const gone = { ANTHROPIC_API_KEY: undefined, ANTHROPIC_AUTH_TOKEN: undefined };
  assert.deepEqual(await planEnv(claude(PLAN), env), gone);
  assert.deepEqual(await planEnv(claude({ loggedIn: false }), env), {}, 'no plan login: the key is all there is');
  assert.deepEqual(await planEnv(claude(PLAN), { ...env, ELLERY_CLAUDE_KEY: '1' }), {}, 'the key was chosen');
  assert.deepEqual(await planEnv(claude(PLAN), { ...env, ANTHROPIC_BASE_URL: 'http://127.0.0.1:1' }), {}, 'the key belongs to another server');
  assert.deepEqual(await planEnv(claude(PLAN), { ...env, ANTHROPIC_BASE_URL: 'https://api.anthropic.com' }), gone, 'the usual address is not another server');
  assert.deepEqual(await planEnv('/nowhere/claude', { PATH: '' }), {}, 'no key: nothing is asked');
  assert.equal(onPlan(JSON.stringify({ ...PLAN, apiProvider: 'bedrock' })), false);
  assert.equal(onPlan(JSON.stringify({ ...PLAN, authMethod: 'oauth_token' })), true, 'claude setup-token');
  assert.equal(onPlan(JSON.stringify({ ...PLAN, authMethod: 'api_key' })), false);
  assert.equal(onPlan('not json'), undefined);
});

test('no answer about the sign-in is asked again, said out loud and never remembered', async () => {
  const env = { PATH: process.env.PATH, ANTHROPIC_API_KEY: 'test-key' };
  const flaky = (silent: number) => {
    const bin = join(mkdtempSync(join(tmpdir(), 'noctis-login-')), 'claude');
    return executable(bin, `#!/usr/bin/env node
const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(bin + '.asked')}, 'x');
if (fs.readFileSync(${JSON.stringify(bin + '.asked')}, 'utf8').length > ${silent}) console.log(${JSON.stringify(JSON.stringify(PLAN))});
`);
  };
  const said: string[] = [];
  const say = (text: string) => { said.push(text); };
  assert.ok('ANTHROPIC_API_KEY' in await planEnv(flaky(1), env, say), 'the second try answers');
  assert.deepEqual(said, []);
  const bin = flaky(2);
  assert.deepEqual(await planEnv(bin, env, say), {});
  assert.match(said.join(), /may be billed/);
  assert.ok('ANTHROPIC_API_KEY' in await planEnv(bin, env, say), 'the next run asks again');
});

test('Claude as Kai really starts without the key', async () => {
  const old = { ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY, ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL, ELLERY_CLAUDE_KEY: process.env.ELLERY_CLAUDE_KEY };
  delete process.env.ANTHROPIC_BASE_URL;
  delete process.env.ELLERY_CLAUDE_KEY;
  process.env.ANTHROPIC_API_KEY = 'test-key';
  try {
    const say = (bin: string) => claudeBackend(bin, new Set(), 'fast').ask('hi', { system: 's', tier: 'fast' });
    assert.equal(await say(claude(PLAN)), 'key: none');
    assert.equal(await say(claude({ loggedIn: false })), 'key: test-key');
  } finally {
    for (const [k, v] of Object.entries(old)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('agents inside the Mac desktop apps are found, newest Claude first', async () => {
  const home = mkdtempSync(join(tmpdir(), 'noctis-apps-'));
  const apps = join(home, 'Applications');
  assert.equal(await inDesktopApp('claude', home, [apps]), undefined);
  const at = (...p: string[]) => join(home, 'Library', 'Application Support', 'Claude', 'claude-code', ...p, 'claude.app', 'Contents', 'MacOS', 'claude');
  const older = executable(at('2.1.99'));
  assert.equal(await inDesktopApp('claude', home, [apps]), older);
  const newer = executable(at('2.1.355', 'ade3ec38'));
  assert.equal(await inDesktopApp('claude', home, [apps]), newer, '2.1.355 is newer than 2.1.99');
  const codex = executable(join(apps, 'ChatGPT.app', 'Contents', 'Resources', 'codex-cli', 'bin', 'codex'));
  assert.equal(await inDesktopApp('codex', home, [apps]), codex);
  assert.equal(await inDesktopApp('opencode', home, [apps]), undefined);
});
