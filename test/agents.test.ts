import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { choosePermission, insideCwd } from '../src/adapters/acp.js';
import { fillArgs } from '../src/adapters/custom.js';
import { availableHarnesses, detectAll } from '../src/adapters/index.js';
import { launchFor, loadAgents, parseRegistry, platformKey } from '../src/agents/registry.js';
import { startAskServer } from '../src/core/ask.js';
import { scanCapabilities, summarizeCapabilities } from '../src/core/capabilities.js';
import { loadConfig } from '../src/core/config.js';
import { executeRun } from '../src/core/run.js';
import type { KaizenEvent } from '../src/core/types.js';

const FAKE_BIN = resolve(process.cwd(), 'test', 'fixtures', 'bin');
const MAIN = resolve(process.cwd(), 'dist', 'src', 'cli', 'main.js');

function repoWith(agents: object): string {
  const r = mkdtempSync(join(tmpdir(), 'kz-agents-'));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: r });
  git('init', '-q');
  git('config', 'user.email', 't@t');
  git('config', 'user.name', 't');
  writeFileSync(join(r, 'package.json'), JSON.stringify({ name: 'demo', type: 'module', scripts: { test: 'node --test' } }));
  writeFileSync(join(r, 'ok.test.js'), "import { test } from 'node:test';\ntest('ok', () => {});\n");
  writeFileSync(join(r, '.gitignore'), '.kaizen/\n');
  git('add', '-A');
  git('commit', '-qm', 'init');
  mkdirSync(join(r, '.kaizen'));
  writeFileSync(join(r, '.kaizen', 'config.json'), JSON.stringify({ verify: 'node --test', agents }));
  return r;
}

async function env<T>(fn: () => Promise<T>): Promise<T> {
  const old = { PATH: process.env.PATH, HOME: process.env.KAIZEN_HOME };
  process.env.PATH = [FAKE_BIN, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter);
  process.env.KAIZEN_HOME = mkdtempSync(join(tmpdir(), 'kz-ahome-'));
  try {
    return await fn();
  } finally {
    process.env.PATH = old.PATH;
    if (old.HOME === undefined) delete process.env.KAIZEN_HOME;
    else process.env.KAIZEN_HOME = old.HOME;
    await loadAgents();
  }
}

test('ACP file access stays inside the checkout, symlinks included', () => {
  const root = mkdtempSync(join(tmpdir(), 'kz-cwd-'));
  writeFileSync(join(root, 'a.txt'), 'x');
  symlinkSync(tmpdir(), join(root, 'out'));
  assert.equal(insideCwd(root, join(root, 'a.txt')), join(root, 'a.txt'));
  assert.equal(insideCwd(root, join(root, 'new', 'b.txt')), join(root, 'new', 'b.txt'), 'new files are fine');
  assert.equal(insideCwd(root, join(root, '..', 'x')), undefined);
  assert.equal(insideCwd(root, join(root, 'out', 'x')), undefined, 'a link pointing out does not count');
  assert.equal(insideCwd(root, 'relative.txt'), undefined, 'ACP paths must be absolute');
});

test('permissions: allow once; a read-only run rejects edits but allows reads', () => {
  const opts = [{ optionId: 'a1', kind: 'allow_always' }, { optionId: 'a', kind: 'allow_once' }, { optionId: 'r', kind: 'reject_once' }];
  assert.equal(choosePermission(opts, 'edit', false), 'a');
  assert.equal(choosePermission(opts, 'edit', true), 'r');
  assert.equal(choosePermission(opts, 'execute', true), 'r');
  assert.equal(choosePermission(opts, 'read', true), 'a');
  assert.equal(choosePermission([], 'edit', false), undefined);
});

test('CLI agents: {prompt} is filled in and a missing optional {model} drops its flag', () => {
  assert.deepEqual(fillArgs(['--yes', '--message', '{prompt}', '--model', '{model}'], { prompt: 'do it' }), ['--yes', '--message', 'do it']);
  assert.deepEqual(fillArgs(['-m', '{model}', 'run: {prompt}'], { prompt: 'p', model: 'x' }), ['-m', 'x', 'run: p']);
});

test('registry entries: an installed binary is used as-is, otherwise a pinned npx or uvx package', async () => {
  await env(async () => {
    // Put an npx on PATH whatever this machine's node layout is.
    const bin = mkdtempSync(join(tmpdir(), 'kz-npx-'));
    writeFileSync(join(bin, 'npx'), '#!/bin/sh\n', { mode: 0o755 });
    process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;
    const entries = parseRegistry(JSON.stringify({ version: '1.0.0', agents: [
      { id: 'standin', name: 'Stand-in', version: '1', description: 'test agent', distribution: { binary: { [platformKey()]: { archive: 'https://x', cmd: './acp-agent', args: ['acp'] } } } },
      { id: 'viaspx', name: 'Via npx', version: '2', description: 'npx agent', distribution: { npx: { package: 'some-agent@2.0.0', args: ['--acp'] } } },
      { id: 'Bad Id', name: 'x', version: '1', description: '', distribution: {} },
    ] }));
    assert.deepEqual(entries.map((e) => e.id), ['standin', 'viaspx']);
    assert.deepEqual(await launchFor(entries[0]!), { via: 'installed', command: 'acp-agent', args: ['acp'], env: undefined });
    assert.deepEqual(await launchFor(entries[1]!), { via: 'npx', command: 'npx', args: ['-y', 'some-agent@2.0.0', '--acp'], env: undefined });
    assert.equal(platformKey('win32', 'x64'), 'windows-x86_64');
    assert.equal(platformKey('darwin', 'arm64'), 'darwin-aarch64');
  });
});

test('an ACP agent does a run: edits through Noctis, asks the manager over MCP, and is verified', async () => {
  await env(async () => {
    const repo = repoWith({ standin: { name: 'Stand-in ACP', acp: { command: 'acp-agent' }, strengths: 'testing ACP' } });
    assert.ok((await availableHarnesses(repo)).has('standin'));
    const ask = await startAskServer(async (q) => `Use tabs. (asked: ${q})`);
    const events: KaizenEvent[] = [];
    try {
      const run = await executeRun({ repo, task: 'Write notes ASK ESCAPE', kind: 'implement', profile: { harness: 'standin' }, config: await loadConfig(repo), mcp: ask.spec('a'), onEvent: (e) => events.push(e) });
      assert.equal(run.status, 'passed', JSON.stringify(events.slice(-3)));
      assert.match(run.summary ?? '', /Working on it\. Done: wrote notes\.md; read \d+ chars; outside write refused; manager said: Use tabs\. \(asked: Tabs or spaces\?\)/);
      assert.equal(run.diff?.files, 1);
      assert.ok(events.some((e) => e.kind === 'tool' && /Write notes\.md/.test(e.text ?? '')));
      assert.ok(events.some((e) => /plan: write notes/.test(e.text ?? '')));
      assert.ok(!existsSync(join(dirname(run.cwd), 'outside.txt')));
    } finally {
      await ask.close();
    }
  });
});

test('a setting the agent cannot take is said in the run, not lost', async () => {
  await env(async () => {
    const repo = repoWith({ standin: { name: 'Stand-in ACP', acp: { command: 'acp-agent' } } });
    await loadAgents(repo);
    const notes = async (profile: object) => {
      const events: KaizenEvent[] = [];
      await executeRun({ repo, task: 'Write notes', kind: 'implement', profile: { harness: 'standin', ...profile }, config: await loadConfig(repo), onEvent: (e) => events.push(e) });
      return events.filter((e) => /does not take/.test(e.text ?? '')).map((e) => e.text);
    };
    assert.deepEqual(await notes({ model: 'big', effort: 'high' }), ['Stand-in ACP does not take these settings from Noctis, so it runs without them: model (big), effort (high)']);
    assert.deepEqual(await notes({}), []);
  });
});

test('installed Grok Build uses ACP stdio and follows xAI exclusions', async () => {
  await env(async () => {
    const fake = mkdtempSync(join(tmpdir(), 'kz-grok-bin-'));
    writeFileSync(join(fake, 'grok'), '#!/bin/sh\n[ "$#" = 2 ] && [ "$1" = agent ] && [ "$2" = stdio ] || exit 2\nexec acp-agent\n', { mode: 0o755 });
    process.env.PATH = [fake, process.env.PATH].join(delimiter);
    const repo = repoWith({});
    assert.ok((await availableHarnesses(repo)).has('grok'));
    const run = await executeRun({
      repo, task: 'Write notes', kind: 'implement', profile: { harness: 'grok' }, config: await loadConfig(repo),
    });
    assert.equal(run.status, 'passed');
    assert.equal(run.diff?.files, 1);
    writeFileSync(join(repo, '.kaizen', 'config.json'), JSON.stringify({ exclude: ['xai'] }));
    assert.ok(!(await availableHarnesses(repo)).has('grok'));
  });
});

test('a read-only ACP run cannot edit, and a missing sign-in is reported plainly', async () => {
  await env(async () => {
    const repo = repoWith({ standin: { acp: { command: 'acp-agent' } } });
    await loadAgents(repo);
    const review = await executeRun({ repo, task: 'Review it', kind: 'review', profile: { harness: 'standin', readOnly: true }, config: await loadConfig(repo) });
    assert.equal(review.status, 'passed');
    assert.match(review.summary ?? '', /edit was rejected/);
    assert.ok(!existsSync(join(repo, 'notes.md')));

    const saved = repoWith({ standin: { name: 'Saved', acp: { command: 'acp-agent', env: { FAKE_ACP_AUTH: 'saved' } } } });
    await loadAgents(saved);
    const ok = await executeRun({ repo: saved, task: 'x', kind: 'implement', profile: { harness: 'standin' }, config: await loadConfig(saved) });
    assert.equal(ok.status, 'passed', 'authenticated with the saved-credentials method, then ran');

    const locked = repoWith({ standin: { name: 'Locked', acp: { command: 'acp-agent', env: { FAKE_ACP_AUTH: 'hard' } } } });
    await loadAgents(locked);
    const events: KaizenEvent[] = [];
    const run = await executeRun({ repo: locked, task: 'x', kind: 'implement', profile: { harness: 'standin' }, config: await loadConfig(locked), onEvent: (e) => events.push(e) });
    assert.equal(run.status, 'error');
    assert.ok(events.some((e) => /Authentication required\. Sign in to Locked once/.test(e.text ?? '')));
  });
});

test('a plain CLI agent and a chat-only API model work too; the API one only ever gets read-only work', async () => {
  let asked = '';
  const srv = createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    asked = String(req.headers.authorization) + ' ' + JSON.parse(body).model;
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: '<think>hm</think>Looks fine; one nit in ok.test.js.' } }], usage: { prompt_tokens: 12, completion_tokens: 7 } }));
  });
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  process.env.KZ_TEST_API_KEY = 'sk-test';
  try {
    await env(async () => {
      const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}/v1`;
      const repo = repoWith({
        clitool: { name: 'CLI tool', cli: { command: 'cli-agent', args: ['--message', '{prompt}', '--model', '{model}'] } },
        cheap: { name: 'Cheap model', api: { endpoint: url, model: 'tiny-1', apiKeyEnv: 'KZ_TEST_API_KEY' }, strengths: 'fast reviews' },
      });
      const found = await detectAll(repo);
      assert.ok(found.find((d) => d.id === 'cheap')?.installed);
      const cli = await executeRun({ repo, task: 'make cli.txt', kind: 'implement', profile: { harness: 'clitool' }, config: await loadConfig(repo) });
      assert.equal(cli.status, 'passed');
      assert.equal(cli.diff?.files, 1);

      const api = await executeRun({ repo, task: 'implement a feature', kind: 'implement', profile: { harness: 'cheap' }, config: await loadConfig(repo) });
      assert.equal(api.profile.readOnly, true, 'forced read-only');
      assert.equal(api.branch, undefined, 'no worktree for a chat model');
      assert.equal(api.summary, 'Looks fine; one nit in ok.test.js.');
      assert.equal(api.usage?.inputTokens, 12);
      assert.equal(asked, 'Bearer sk-test tiny-1');

      const caps = summarizeCapabilities(await scanCapabilities(['cheap', 'clitool'], repo));
      assert.match(caps, /- cheap: fast reviews \(chat only: cannot open or change files/);
      assert.match(caps, /- clitool: a command-line coding agent/);
    });
  } finally {
    delete process.env.KZ_TEST_API_KEY;
    srv.close();
  }
});

test('noctis agents lists the registry and adds an installed one without asking', async () => {
  const home = mkdtempSync(join(tmpdir(), 'kz-cli-'));
  const reg = join(home, 'registry.json');
  writeFileSync(reg, JSON.stringify({ version: '1.0.0', agents: [
    { id: 'standin', name: 'Stand-in', version: '1', description: 'a test ACP agent', distribution: { binary: { [platformKey()]: { archive: 'https://x', cmd: './acp-agent', args: [] } } } },
    { id: 'remoteonly', name: 'Remote', version: '1', description: 'binary for another platform', distribution: { binary: { 'plan9-x86_64': { archive: 'https://x', cmd: './nope' } } } },
  ] }));
  const run = (...a: string[]) => execFileSync(process.execPath, [MAIN, 'agents', ...a], { env: { ...process.env, KAIZEN_HOME: home, KAIZEN_ACP_REGISTRY: reg, PATH: [FAKE_BIN, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter) }, cwd: home, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  assert.match(run(), /◐ standin\s+a test ACP agent[\s\S]*· remoteonly/);
  assert.match(run('add', 'standin'), /Added Stand-in \(acp-agent\)/);
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'agents.json'), 'utf8')).agents.standin.acp, { command: 'acp-agent', args: [] });
  assert.match(run(), /● standin/);
  assert.throws(() => run('add', 'remoteonly'), /not installed here/);
  assert.match(run('remove', 'standin'), /Removed standin/);
});
