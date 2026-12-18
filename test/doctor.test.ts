import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { commandCheck, isKaizenAgent, claudeMethod, cleanVersion, doctor, instructionTokens, parseCodexLogin, redact, tokenChecks } from '../src/core/doctor.js';
import { formatReport, visibleWidth } from '../src/cli/report.js';

test('redact hides keys, masked keys, tokens and emails', () => {
  const s = redact('Logged in using an API key - sk-proj-***ABCDE; key sk-ant-api03-abcdefghijklmnop; ghp_abcdefghijklmnopqrstuvwxyz; AIzaSyA1234567890abcdef; me@example.com');
  assert.doesNotMatch(s, /sk-|ghp_|AIza|example\.com|ABCDE/);
  assert.match(s, /\[hidden\]/);
  assert.equal(redact('2.1.325 (Claude Code)'), '2.1.325 (Claude Code)');
});

test('Codex login status never yields the key itself', () => {
  assert.deepEqual(parseCodexLogin('Logged in using ChatGPT'), { state: 'signed-in', method: 'ChatGPT' });
  const k = parseCodexLogin('Logged in using an API key - sk-proj-***ABCDE');
  assert.deepEqual(k, { state: 'signed-in', method: 'API key' });
  assert.equal(parseCodexLogin('Not logged in').state, OPENAI() ? 'signed-in' : 'signed-out');
  assert.equal(parseCodexLogin('something new').state, 'unknown');
});
const OPENAI = () => Boolean(process.env.OPENAI_API_KEY);

test('Claude auth method names are plain words', () => {
  assert.equal(claudeMethod('Login method: Claude Max account'), 'Claude Max');
  assert.equal(claudeMethod('claude.ai'), 'Claude account');
  assert.equal(claudeMethod('api_key'), 'API key');
});

test('versions are cleaned from noisy --version output', () => {
  assert.equal(cleanVersion('2.1.325 (Claude Code)'), '2.1.325');
  assert.equal(cleanVersion('codex-cli 0.130.0'), '0.130.0');
  assert.equal(cleanVersion('opencode v1.4.2\n'), '1.4.2');
  assert.equal(cleanVersion('Warning: something\nhermes 0.9.1'), '0.9.1');
  assert.equal(cleanVersion('claude: only `claude -p "<prompt>"` is supported here'), undefined, 'errors are not versions');
});

test('always-loaded instructions count @imports', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kz-doc-'));
  writeFileSync(join(dir, 'AGENTS.md'), 'x'.repeat(4000));
  writeFileSync(join(dir, 'CLAUDE.md'), '@AGENTS.md\n');
  assert.equal(instructionTokens(join(dir, 'CLAUDE.md')), 1000 + 3);
  assert.equal(instructionTokens(join(dir, 'missing.md')), 0);
});

test('token checks read the real settings and flag what to fix', async () => {
  const home = mkdtempSync(join(tmpdir(), 'kz-home-'));
  const old = process.env.HOME;
  process.env.HOME = home;
  try {
    mkdirSync(join(home, '.claude'), { recursive: true });
    writeFileSync(join(home, '.claude', 'CLAUDE.md'), 'y'.repeat(20000));
    writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ env: { BASH_MAX_OUTPUT_LENGTH: '20000', MAX_MCP_OUTPUT_TOKENS: '10000' }, model: 'sonnet' }));
    writeFileSync(join(home, '.claude.json'), JSON.stringify({ mcpServers: Object.fromEntries([1, 2, 3, 4, 5, 6].map((i) => [`s${i}`, {}])) }));
    const { checks, alwaysLoaded } = await tokenChecks();
    const by = Object.fromEntries(checks.map((c) => [c.id, c]));
    assert.equal(alwaysLoaded, 5000);
    assert.equal(by.instructions!.status, 'warn');
    assert.equal(by.caps!.status, 'good');
    assert.equal(by.mcp!.status, 'warn');
    assert.match(by.model!.detail, /sonnet/);
  } finally {
    process.env.HOME = old;
  }
});

test('doctor report renders aligned and contains no secrets', async () => {
  const old = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'sk-ant-api03-SECRETSECRETSECRET';
  try {
    const r = await doctor();
    const text = formatReport(r);
    assert.doesNotMatch(text + JSON.stringify(r), /SECRETSECRET/);
    assert.ok(r.clis.length >= 10, 'checks many harnesses');
    assert.ok(r.kaizen.version.match(/^\d+\.\d+\.\d+$/));
    assert.equal(visibleWidth('\x1b[38;2;1;2;3mabc\x1b[0m'), 3);
  } finally {
    if (old === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = old;
  }
});

test('a different program named kaizen is reported, with the fix', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kz-path-'));
  const other = join(dir, 'other'); const ours = join(dir, 'ours');
  mkdirSync(other); mkdirSync(ours);
  writeFileSync(join(other, 'kaizen'), '#!/bin/sh\necho HUD\n', { mode: 0o755 });
  const { symlinkSync } = await import('node:fs');
  symlinkSync(join(process.cwd(), 'dist', 'src', 'cli', 'main.js'), join(ours, 'kaizen'));
  assert.equal(isKaizenAgent(join(ours, 'kaizen')), true);
  assert.equal(isKaizenAgent(join(other, 'kaizen')), false);
  const old = process.env.PATH;
  try {
    process.env.PATH = `${other}:${ours}`;
    const bad = await commandCheck();
    assert.equal(bad.status, 'warn');
    assert.match(bad.detail, /another program/);
    assert.match(bad.fix ?? '', /kaizen-old/);
    process.env.PATH = `${ours}:${other}`;
    assert.match((await commandCheck()).detail, /Noctis runs first/);
    process.env.PATH = ours;
    assert.equal((await commandCheck()).status, 'good');
  } finally {
    process.env.PATH = old;
  }
});

test('the server can start a run and report doctor results', async () => {
  const { createServer } = await import('node:http');
  const { execFileSync } = await import('node:child_process');
  const { createHandler } = await import('../src/daemon/server.js');
  const repo = mkdtempSync(join(tmpdir(), 'kz-api-'));
  execFileSync('git', ['init', '-q'], { cwd: repo });
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: repo });
  const server = createServer((req, res) => void createHandler(repo, 'tok')(req, res));
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const auth = { authorization: 'Bearer tok', 'content-type': 'application/json' };
  try {
    assert.equal((await fetch(`${base}/api/runs`, { method: 'POST', body: '{"task":"x"}' })).status, 401);
    assert.equal((await fetch(`${base}/api/runs`, { method: 'POST', headers: auth, body: '{"task":""}' })).status, 400);
    const d = await (await fetch(`${base}/api/doctor`, { headers: auth })).json() as { clis: unknown[]; tokens: Array<{ id: string }> };
    assert.ok(d.clis.length >= 10);
    assert.ok(d.tokens.some((t) => t.id === 'command'));
    assert.equal((await fetch(`${base}/favicon.ico`)).status, 204);
  } finally {
    server.close();
  }
});
