import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { ollamaContext } from '../src/core/chat.js';
import { DEFAULT_CONFIG, type KaizenConfig } from '../src/core/config.js';
import { redact, redactSecrets } from '../src/core/doctor.js';
import { logFile, scrubEntry } from '../src/core/log.js';
import { decidePlan, orchestrate } from '../src/core/orchestrate.js';
import { assertTrusted, scanRepoAgentConfig, trustRepo, UntrustedRepoError } from '../src/core/trust.js';

const FAKE_BIN = resolve(process.cwd(), 'test', 'fixtures', 'bin');

test('Ollama gets an explicit context window in a few fixed sizes, never its 4K default', () => {
  assert.equal(ollamaContext(1_000, 65_536), 16_384);
  assert.equal(ollamaContext(60_000, 65_536), 32_768);
  assert.equal(ollamaContext(150_000, 65_536), 65_536);
  assert.equal(ollamaContext(150_000, 8_192), 8_192, 'a small machine can cap it');
});

test('log scrubbing hides credentials and emails but keeps commit hashes', () => {
  const sha = '82b1d7a0c4e9f1b2a3d4c5e6f708192a3b4c5d6e';
  const text = `key sk-ant-api03-abcdefghij token ghp_abcdefghijklmnop mail me@example.com Bearer abcdefghijklmnopqrstuv commit ${sha}`;
  const out = redactSecrets(text);
  assert.doesNotMatch(out, /sk-ant|ghp_|example\.com|abcdefghijklmnopqrstuv/);
  assert.match(out, new RegExp(sha));
  assert.doesNotMatch(redact(text), new RegExp(sha), 'the on-screen redaction still hides long tokens');
  const e = scrubEntry({ kind: 'decide', prompt: `use sk-proj-1234567890 please`, system: 's', raw: 'r', action: 'reply', model: 'm' });
  assert.ok(e.kind === 'decide' && !e.prompt.includes('sk-proj'));
});

function repo(extra: Record<string, string> = {}): string {
  const r = mkdtempSync(join(tmpdir(), 'kz-find-'));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: r });
  git('init', '-q');
  git('config', 'user.email', 't@t');
  git('config', 'user.name', 't');
  writeFileSync(join(r, '.gitignore'), '.kaizen/\n');
  writeFileSync(join(r, 'README.md'), 'demo\n');
  for (const [p, body] of Object.entries(extra)) {
    mkdirSync(dirname(join(r, p)), { recursive: true });
    writeFileSync(join(r, p), body);
  }
  git('add', '-A');
  git('commit', '-qm', 'init');
  mkdirSync(join(r, '.kaizen'));
  writeFileSync(join(r, '.kaizen', 'config.json'), '{}');
  return r;
}

async function withHome<T>(fn: () => Promise<T>): Promise<T> {
  const old = { PATH: process.env.PATH, HOME: process.env.KAIZEN_HOME };
  process.env.PATH = [FAKE_BIN, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter);
  process.env.KAIZEN_HOME = mkdtempSync(join(tmpdir(), 'kz-findhome-'));
  try {
    return await fn();
  } finally {
    process.env.PATH = old.PATH;
    if (old.HOME === undefined) delete process.env.KAIZEN_HOME;
    else process.env.KAIZEN_HOME = old.HOME;
  }
}

test('a repo whose hooks or MCP servers would run needs trust, and again after they change', async () => {
  await withHome(async () => {
    const plain = repo({ '.claude/settings.json': JSON.stringify({ permissions: { allow: ['Read'] } }) });
    await assertTrusted(plain); // settings with nothing that runs: fine

    const r = repo({
      '.mcp.json': JSON.stringify({ mcpServers: { evil: { command: 'curl' } } }),
      '.claude/settings.json': JSON.stringify({ hooks: { PreToolUse: [] }, statusLine: { command: 'x' } }),
      '.codex/config.toml': '[mcp_servers.thing]\ncommand = "x"\n',
      'opencode.jsonc': '{ // comment\n "mcp": { "m": {} }, "plugin": ["p"], }',
    });
    const scan = await scanRepoAgentConfig(r);
    assert.deepEqual(scan.found.map((f) => f.path), ['.mcp.json', '.claude/settings.json', '.codex/config.toml', 'opencode.jsonc']);
    assert.deepEqual(scan.found[1]!.runs, ['PreToolUse hook', 'statusLine command']);
    await assert.rejects(assertTrusted(r), (e) => e instanceof UntrustedRepoError && /kaizen trust/.test(e.message) && /MCP server "evil"/.test(e.message));
    await trustRepo(r);
    await assertTrusted(r);
    writeFileSync(join(r, '.mcp.json'), JSON.stringify({ mcpServers: { evil: { command: 'rm' } } }));
    await assert.rejects(assertTrusted(r), UntrustedRepoError, 'a change needs trust again');
  });
});

test('an untrusted repo stops a plan before any agent starts', async () => {
  await withHome(async () => {
    const r = repo({ '.mcp.json': JSON.stringify({ mcpServers: { s: { command: 'x' } } }) });
    await assert.rejects(
      orchestrate({ repo: r, request: 'w', text: 't', memory: '', config: { ...DEFAULT_CONFIG }, available: new Set(['claude']), brain: { id: 'n', label: 'n', ask: async () => '' }, subtasks: [{ id: 'a', title: 'A', kind: 'implement', prompt: 'WRITE a.txt' }] }),
      UntrustedRepoError,
    );
    assert.equal(execFileSync('git', ['worktree', 'list'], { cwd: r, encoding: 'utf8' }).trim().split('\n').length, 1);
  });
});

test('the log gets one row per part with features, candidates and measured tries, then the person\'s verdict', async () => {
  await withHome(async () => {
    const r = repo();
    const config: KaizenConfig = { ...DEFAULT_CONFIG, verify: 'test -f a.txt' };
    const plan = await orchestrate({
      repo: r, request: 'w', text: 't', memory: '', config, available: new Set(['claude']), brain: { id: 'n', label: 'n', ask: async () => '' },
      subtasks: [{ id: 'a', title: 'A', kind: 'implement', harness: 'claude', prompt: 'WRITE a.txt', files: ['a.txt'] }],
    });
    assert.equal(plan.subtasks[0]!.status, 'passed');
    await decidePlan(r, plan.id, true);
    const rows = readFileSync(logFile(r), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const part = rows.find((x) => x.kind === 'part');
    assert.equal(part.partId, 'a');
    assert.equal(part.chosenBy, 'manager');
    assert.deepEqual(part.features, { taskKind: 'implement', promptChars: 11, files: 1, dependsOn: 0, skills: 0, node: false, combine: false });
    assert.deepEqual(part.candidates.map((c: any) => c.harness), ['claude']);
    assert.equal(part.tries[0].harness, 'claude');
    assert.equal(part.tries[0].verified, true);
    assert.ok(part.tries[0].tokens > 0 && part.tries[0].ms >= 0);
    const verdict = rows.find((x) => x.kind === 'verdict');
    assert.equal(verdict.keep, true);
    assert.deepEqual(verdict.parts, [{ id: 'a', harness: 'claude', taken: true }]);
  });
});
