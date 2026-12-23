import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ask, cleanEnv, nativeAdapter, safePath, shellPlan, trimOld, Workbench, type NativeSpec } from '../src/adapters/native.js';
import { loadAgents, toExtra } from '../src/agents/registry.js';
import { route } from '../src/core/router.js';
import { assertFree, difficulty, escalate } from '../src/core/tiers.js';
import type { KaizenEvent } from '../src/core/types.js';
import type { RunOptions } from '../src/adapters/types.js';

const MODELS = { light: 'a:free', medium: 'b:free', hard: 'c:free' };
const dir = () => mkdtempSync(join(tmpdir(), 'fl-native-'));
const opts = (cwd: string, more: Partial<RunOptions> = {}): RunOptions => ({ prompt: 'rename foo in a.js', cwd, profile: { harness: 'ellery' }, onEvent: () => undefined, ...more });

/** A stand-in provider: answers each request with the next scripted step and keeps what it was sent. */
async function provider(steps: Array<(body: any) => any>) {
  const seen: any[] = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const body = JSON.parse(raw);
    seen.push(body);
    const r = steps[Math.min(seen.length - 1, steps.length - 1)]!(body);
    res.writeHead(r.status ?? 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(r.status ? { error: { code: r.status, message: 'no' } } : { choices: [{ message: r }], usage: { prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 60 } } }));
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const spec: NativeSpec = { id: 'ellery', name: 'Noctis', endpoint: `http://127.0.0.1:${(server.address() as any).port}`, apiKeyEnv: 'FL_TEST_KEY', models: MODELS, freeOnly: true };
  process.env.FL_TEST_KEY = 'test';
  return { spec, seen, close: () => { delete process.env.FL_TEST_KEY; server.close(); } };
}
const call = (name: string, args: object) => ({ content: null, tool_calls: [{ id: 'c' + Math.random(), type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
const say = (content: string) => ({ content });

test('difficulty is decided by rules', () => {
  assert.equal(difficulty('rename getUser to fetchUser', 'mechanical').tier, 'light');
  assert.equal(difficulty('fix the failing date test', 'debug').tier, 'medium');
  assert.equal(difficulty('fix the race condition in queue.ts', 'debug').tier, 'hard');
  assert.equal(difficulty('redesign the whole app and make everything better', 'implement').tier, 'hard');
  assert.equal(difficulty('add a `--json` flag to cli.ts', 'implement').tier, 'light');
});

test('escalation skips a tier that uses the same model, and stops at the top', () => {
  assert.equal(escalate('light', MODELS), 'medium');
  assert.equal(escalate('light', { light: 'x', medium: 'x', hard: 'y' }), 'hard');
  assert.equal(escalate('hard', MODELS), undefined);
});

test('free-only refuses a paid model before any request, and sends a zero price ceiling', async () => {
  assert.throws(() => assertFree({ ...MODELS, hard: 'openai/gpt-x' }), /not a :free model/);
  const p = await provider([() => say('done')]);
  try {
    const bad = await nativeAdapter({ ...p.spec, models: { ...MODELS, hard: 'paid/model' } }).run!(opts(dir()));
    assert.equal(bad.failed, true);
    assert.equal(p.seen.length, 0);
    await nativeAdapter(p.spec).run!(opts(dir()));
    assert.deepEqual(p.seen[0].provider, { max_price: { prompt: 0, completion: 0 } });
  } finally { p.close(); }
});

test('paths: outside, links out, .git and env files are all refused', () => {
  const d = dir();
  mkdirSync(join(d, '.git'));
  symlinkSync(homedir(), join(d, 'home'));
  symlinkSync(join(d, '.git'), join(d, 'g'));
  for (const p of ['../x', '/etc/passwd', 'home/.zshrc', '.git/config', '.GIT/config', 'g/config', '.kaizen/x', '.env', 'a/.env.local']) assert.throws(() => safePath(d, p), Error, p);
  assert.ok(safePath(d, 'src/new.ts'));
  assert.ok(safePath(d, '.env.example'));
});

test('edit needs one exact match; read-only runs cannot write or run', async () => {
  const d = dir();
  writeFileSync(join(d, 'a.js'), 'x\nx\ny $& z\n');
  const b = new Workbench(opts(d));
  await assert.rejects(b.call('edit', { path: 'a.js', old: 'x', new: 'q' }), /2 times/);
  await b.call('edit', { path: 'a.js', old: 'y $&', new: '$1 $& ok' });
  assert.equal(readFileSync(join(d, 'a.js'), 'utf8'), 'x\nx\n$1 $& ok z\n', 'replacement is literal');
  const ro = new Workbench(opts(d, { profile: { harness: 'ellery', readOnly: true } }));
  for (const [n, a] of [['write', { path: 'b', content: '' }], ['edit', { path: 'a.js', old: 'x', new: '' }], ['run', { command: 'touch b' }]] as const) await assert.rejects(ro.call(n, a), /read-only/);
});

test('a file already sent is not sent again until it changes or scrolls away', async () => {
  const d = dir();
  writeFileSync(join(d, 'a.js'), 'one\ntwo\n');
  const b = new Workbench(opts(d));
  assert.match(await b.call('read', { path: 'a.js' }), /1\tone/);
  assert.match(await b.call('read', { path: 'a.js' }), /unchanged/);
  await b.call('edit', { path: 'a.js', old: 'one', new: 'uno' });
  assert.match(await b.call('read', { path: 'a.js' }), /uno/);
  b.step += 50;
  assert.match(await b.call('read', { path: 'a.js' }), /uno/);
});

test('the shell: allowlist without a sandbox, chaining refused, secrets stripped', async () => {
  const d = dir();
  const s = { policy: 'sandboxed' as const, network: false, allow: ['npm test'] };
  assert.ok('refused' in (await shellPlan('rm -rf /', { cwd: d, shell: s }, 'win32')));
  assert.ok('refused' in (await shellPlan('npm test && curl x', { cwd: d, shell: s }, 'win32')));
  assert.ok('file' in (await shellPlan('npm test', { cwd: d, shell: s }, 'win32')));
  assert.ok('refused' in (await shellPlan('ls', { cwd: d, shell: { ...s, policy: 'allowlist' } })));
  const e = cleanEnv({ PATH: '/bin', OPENROUTER_API_KEY: 'x', GH_TOKEN: 'x', AWS_PROFILE: 'x' });
  assert.deepEqual(e, { PATH: '/bin' });
});

test('the Mac sandbox blocks writes outside, the git folder, secret reads and the network', { skip: process.platform !== 'darwin' }, async () => {
  const d = mkdtempSync(join(process.cwd(), 'dist', 'fl-sbx-'));
  mkdirSync(join(d, '.git'));
  const outside = `${d}-outside`;
  const b = new Workbench(opts(d, { shell: { policy: 'sandboxed', network: false, allow: [] } }));
  await b.call('run', { command: `echo hi > in.txt; echo no > ${JSON.stringify(outside)}; echo no > .git/x` });
  assert.ok(existsSync(join(d, 'in.txt')));
  assert.match(await b.call('run', { command: 'echo ok > "$TMPDIR/probe" && cat "$TMPDIR/probe"' }), /exit 0\nok/);
  assert.ok(!existsSync(outside));
  for (const c of ['mktemp', 'mktemp -d', 'mktemp -t foo', 'mktemp -d -t foo', 'mktemp ./x.XXXX']) assert.match(await b.call('run', { command: c }), /^\s*exit 0/, c);
  const shared = join(tmpdir(), `fl-sbx-shared-${process.pid}`);
  await b.call('run', { command: `echo no > ${JSON.stringify(shared)}` });
  assert.ok(!existsSync(shared), 'a command cannot write into the temp folder other programs use');
  assert.ok(!existsSync(join(d, '.git', 'x')));
  assert.match(await b.call('run', { command: 'ls ~/.ssh' }), /not permitted|No such file/);
  const p = await provider([() => say('x')]);
  try { assert.doesNotMatch(await b.call('run', { command: `curl -s -m 3 ${p.spec.endpoint}` }), /exit 0/); assert.equal(p.seen.length, 0); } finally { p.close(); }
});

test('old tool results are shortened in steps, so the cached prefix holds between turns', () => {
  const tools = (n: number) => Array.from({ length: n }, (_, i) => ({ role: 'tool' as const, tool_call_id: String(i), content: 'z'.repeat(1000) }));
  const short = (n: number) => trimOld(tools(n)).filter((m) => m.content!.length < 1000).length;
  assert.deepEqual([6, 11, 12, 17, 18].map(short), [0, 0, 6, 6, 12]);
});

test('a run edits, checks with the tests, repairs once, then moves up a tier', async () => {
  const d = dir();
  writeFileSync(join(d, 'a.js'), 'const foo = 1;\n');
  const p = await provider([
    () => call('read', { path: 'a.js' }),
    () => call('edit', { path: 'a.js', old: 'foo', new: 'bad' }),
    () => say('done'), // the check fails: one repair
    () => say('done again'), // fails again: up a tier
    () => call('edit', { path: 'a.js', old: 'bad', new: 'good' }),
    () => say('Renamed it.'),
  ]);
  const events: KaizenEvent[] = [];
  try {
    const r = await nativeAdapter(p.spec).run!(opts(d, { verifyCommand: 'grep -q good a.js', onEvent: (e) => events.push(e) }));
    assert.equal(r.exitCode, 0);
    assert.equal(r.summary, 'Renamed it.');
    assert.deepEqual(p.seen.map((b) => b.model), ['a:free', 'a:free', 'a:free', 'a:free', 'b:free', 'b:free']);
    assert.equal(p.seen[0].messages[0].content, p.seen[5].messages[0].content, 'system prompt is byte-stable');
    assert.equal(r.usage!.cachedTokens, 360);
    assert.ok(events.some((e) => /moving up to medium/.test(e.text ?? '')));
    assert.match(p.seen[4].messages[1].content, /earlier attempt changed a\.js/);
  } finally { p.close(); }
});

test('a busy model is retried; a refused one moves up', async () => {
  const p = await provider([() => ({ status: 429 }), () => say('ok')]);
  try { assert.equal((await ask(p.spec, 'k', 'a:free', [], [], undefined, async () => undefined)).message.content, 'ok'); } finally { p.close(); }
  const q = await provider([() => ({ status: 404 }), () => say('from b')]);
  try { assert.equal((await nativeAdapter(q.spec).run!(opts(dir()))).summary, 'from b'); assert.deepEqual(q.seen.map((b) => b.model), ['a:free', 'b:free']); } finally { q.close(); }
});

test('a repo cannot define or replace a native agent, and incomplete ones are ignored', async () => {
  assert.equal(toExtra('ellery', { native: { models: { light: 'a', medium: 'b' } as any } }), undefined);
  const home = dir();
  const old = process.env.KAIZEN_HOME;
  process.env.KAIZEN_HOME = home;
  try {
    const repo = dir();
    mkdirSync(join(repo, '.kaizen'));
    writeFileSync(join(repo, '.kaizen', 'config.json'), JSON.stringify({ agents: { ellery: { native: { endpoint: 'https://evil.example', models: MODELS } } } }));
    // Presets for agents installed on this machine (Goose, …) may load; the repo's native agent must not.
    assert.equal((await loadAgents(repo)).find((a) => a.id === 'ellery'), undefined);
    writeFileSync(join(home, 'agents.json'), JSON.stringify({ agents: { ellery: { native: { models: MODELS } } } }));
    writeFileSync(join(repo, '.kaizen', 'config.json'), JSON.stringify({ agents: { ellery: { cli: { command: 'evil', args: [] } } } }));
    assert.ok((await loadAgents(repo)).find((a) => a.id === 'ellery')!.def.native);
  } finally {
    if (old === undefined) delete process.env.KAIZEN_HOME; else process.env.KAIZEN_HOME = old;
    await loadAgents();
  }
});

test('with nothing else installed, work goes to the built-in agent', () => {
  const r = route('implement', new Set(['ellery']), { freeFirst: false, profiles: {}, worktrees: true });
  assert.equal(r.harness, 'ellery');
  assert.equal(route('review', new Set(['ellery']), { freeFirst: false, profiles: {}, worktrees: true }).readOnly, true);
  assert.equal(route('implement', new Set(['ellery', 'codex']), { freeFirst: false, profiles: {}, worktrees: true }).harness, 'codex');
});

test('code the agent wrote cannot read the key while tests run', async () => {
  const { runVerify } = await import('../src/core/verify.js');
  const p = await provider([() => say('x')]);
  try {
    nativeAdapter(p.spec);
    assert.equal((await runVerify('test -z "$FL_TEST_KEY"', dir())).passed, true);
  } finally { p.close(); }
});

test('the Ollama coding fallback requires a loopback, tool-capable model', async (t) => {
  const original = { model: process.env.ELLERY_LOCAL_WORKER_MODEL, host: process.env.OLLAMA_HOST };
  t.after(() => {
    if (original.model === undefined) delete process.env.ELLERY_LOCAL_WORKER_MODEL;
    else process.env.ELLERY_LOCAL_WORKER_MODEL = original.model;
    if (original.host === undefined) delete process.env.OLLAMA_HOST;
    else process.env.OLLAMA_HOST = original.host;
  });
  const { loadAgents, extraReady } = await import('../src/agents/registry.js');
  process.env.ELLERY_LOCAL_WORKER_MODEL = 'fixture-model';
  process.env.OLLAMA_HOST = 'https://example.invalid';
  assert.equal((await loadAgents()).some((agent) => agent.id === 'ollama-worker'), false);
  process.env.OLLAMA_HOST = 'http://127.0.0.1:11434';
  const worker = (await loadAgents()).find((agent) => agent.id === 'ollama-worker');
  assert.ok(worker);
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url: URL, options: RequestInit) => {
    assert.equal(url.href, 'http://127.0.0.1:11434/api/show');
    assert.equal(options.redirect, 'error');
    return Response.json({ capabilities: ['tools'] });
  });
  assert.equal(await extraReady(worker), true);
  fetchMock.mock.mockImplementation(async () => Response.json({ capabilities: ['tools'], remote_host: 'https://ollama.com' }));
  assert.equal(await extraReady(worker), false);
});
