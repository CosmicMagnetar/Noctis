import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { FAKE_LLAMA, writeGguf } from './gguf.js';

/**
 * The built `ellery` command, end to end, as a person runs it: a real process, a real git repo, an
 * isolated home, stand-in agents (test/fixtures/bin) and a stand-in llama-server on PATH. Nothing on
 * the developer's machine is visible to it (PATH holds only stand-ins, node and git), and no API key
 * reaches it, so it can never spend money.
 */

const MAIN = resolve(process.cwd(), 'dist', 'src', 'cli', 'main.js');
const STAND_INS = resolve(process.cwd(), 'test', 'fixtures', 'bin');
const isWin = process.platform === 'win32';
let home: string;
let repo: string;
let env: NodeJS.ProcessEnv;

function which(bin: string): string {
  return execFileSync(isWin ? 'where' : 'which', [bin]).toString().split(/\r?\n/)[0]!.trim();
}

before(() => {
  home = mkdtempSync(join(tmpdir(), 'kz-cli-home-'));
  // Only node, npm, git and the stand-ins on PATH: a real claude, codex or ollama next to git must not be found.
  const bin = join(home, 'bin');
  mkdirSync(bin);
  for (const [name, target] of [['node', process.execPath], ['git', which('git')], ['npm', which('npm')]] as const) {
    const to = join(bin, isWin ? `${name}${name === 'npm' ? '.cmd' : '.exe'}` : name);
    try { symlinkSync(target, to); } catch { copyFileSync(target, to); }
  }
  // The stand-in llama-server, by its real name.
  const llama = join(bin, isWin ? 'llama-server.cmd' : 'llama-server');
  writeFileSync(llama, isWin ? `@"${process.execPath}" "${FAKE_LLAMA}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${FAKE_LLAMA}" "$@"\n`);
  chmodSync(llama, 0o755);
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/(KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/i.test(k) && !k.startsWith('KAIZEN_') && !k.startsWith('NODE_TEST') && !k.startsWith('OLLAMA') && k !== 'LLAMA_SERVER'));
  env = {
    ...clean,
    // /bin for sh (npm scripts need it); it holds no agents.
    PATH: [STAND_INS, bin, ...(isWin ? [dirname(process.env.ComSpec ?? 'C:\\Windows\\System32\\cmd.exe')] : ['/bin'])].join(delimiter),
    KAIZEN_DESKTOP_AGENTS: 'off',
    HOME: home, USERPROFILE: home,
    KAIZEN_HOME: join(home, '.kaizen'),
    KAIZEN_BENCH_RESULTS: join(home, 'bench-results'),
    KAIZEN_GGUF_DIRS: join(home, 'models'),
    OLLAMA_MODELS: join(home, 'ollama'),
    // A loopback address nothing listens on, so the real Ollama (if any) is never asked.
    OLLAMA_HOST: 'http://127.0.0.1:9',
    NO_COLOR: '1',
  };
  repo = join(home, 'repo');
  mkdirSync(repo);
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, env });
  git('init', '-q');
  git('config', 'user.email', 't@t');
  git('config', 'user.name', 't');
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }));
  writeFileSync(join(repo, 'slug.js'), "export function slugify(s) {\n  return s.toLowerCase().replace(/ /g, '-');\n}\n");
  writeFileSync(join(repo, 'slug.test.js'), "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { slugify } from './slug.js';\ntest('p', () => assert.equal(slugify('  Hello,   World!! '), 'hello-world'));\n");
  git('add', '-A');
  git('commit', '-qm', 'init');
  mkdirSync(join(home, 'models'));
  writeGguf(join(home, 'models', 'tiny-0.5b-Q4_K_M.gguf'), { 'general.architecture': 'qwen2', 'general.size_label': '0.5B' });
});

const procs: Array<ReturnType<typeof spawn>> = [];
after(() => { for (const p of procs) p.kill(); });

function fl(args: string[], o: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): Promise<{ code: number; out: string; err: string }> {
  return new Promise((ok) => {
    const p = spawn(process.execPath, [MAIN, ...args], { cwd: o.cwd ?? repo, env: { ...env, ...o.env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    const t = setTimeout(() => p.kill(), o.timeoutMs ?? 60_000);
    p.on('close', (code) => { clearTimeout(t); ok({ code: code ?? -1, out, err }); });
  });
}

/** Start a long-running command and resolve once its output matches. */
function flUntil(args: string[], ready: RegExp, o: { env?: NodeJS.ProcessEnv } = {}): Promise<{ proc: ReturnType<typeof spawn>; out: () => string }> {
  return new Promise((ok, fail) => {
    const p = spawn(process.execPath, [MAIN, ...args], { cwd: repo, env: { ...env, ...o.env }, stdio: ['ignore', 'pipe', 'pipe'] });
    procs.push(p);
    let out = '';
    const t = setTimeout(() => fail(new Error(`not ready: ${out}`)), 30_000);
    const on = (d: Buffer) => { out += d; if (ready.test(out)) { clearTimeout(t); ok({ proc: p, out: () => out }); } };
    p.stdout!.on('data', on);
    p.stderr!.on('data', on);
    p.on('close', () => fail(new Error(`exited: ${out}`)));
  });
}

test('version, help and unknown commands', async () => {
  const v = await fl(['--version']);
  assert.equal(v.code, 0);
  assert.match(v.out, /\d+\.\d+\.\d+/);
  const h = await fl(['--help']);
  assert.equal(h.code, 0);
  assert.match(h.out, /^noctis —/);
  assert.match(h.out, /^  noctis +chat with Kai/m);
  assert.match(h.out, /noctis local route/);
  assert.match(h.out, /bench --cascade/);
  const quick = await fl(['help']);
  assert.equal(quick.code, 0);
  assert.match(quick.out, /noctis setup/);
  assert.doesNotMatch(quick.out, /bench --cascade/);
  assert.equal((await fl(['help', 'all'])).out, h.out);
  assert.equal((await fl(['frobnicate'])).code, 2);
});

test('setup reports a usable project and handles a machine without agents', async () => {
  const ready = await fl(['setup', '--json']);
  assert.equal(ready.code, 0, ready.err);
  assert.equal(JSON.parse(ready.out).ready, true);
  const empty = await fl(['setup', '--json'], { cwd: home, env: { PATH: join(home, 'bin') } });
  assert.equal(empty.code, 0, empty.err);
  const report = JSON.parse(empty.out);
  assert.equal(report.ready, false);
  assert.equal(report.repo, null);
  assert.deepEqual(report.agents, []);
  assert.match(report.next.join(' '), /Install Claude Code, Codex/);
});

test('detect and doctor see the stand-in agent and nothing else', async () => {
  const d = await fl(['detect', '--json']);
  assert.equal(d.code, 0, d.err);
  const found = JSON.parse(d.out) as Array<{ id: string; installed: boolean; runnable: boolean }>;
  assert.deepEqual(found.filter((x) => x.installed).map((x) => x.id), ['claude']);
  const doc = await fl(['doctor', '--json']);
  assert.equal(doc.code, 0, doc.err);
  assert.ok(JSON.parse(doc.out).clis.some((c: { id?: string; name?: string; installed: boolean }) => c.installed));
});

test('init, verify, run, runs, show, keep: the whole loop from the command line', async () => {
  const init = await fl(['init']);
  assert.equal(init.code, 0, init.err);
  assert.match(init.out, /wrote\s+AGENTS\.md/);
  assert.match(init.out, /Verify command: npm/);
  execFileSync('git', ['add', '-A'], { cwd: repo, env });
  execFileSync('git', ['commit', '-qm', 'ellery init'], { cwd: repo, env });

  const before = await fl(['verify']);
  assert.equal(before.code, 1, 'the sample repo starts with a failing test');
  assert.match(before.out, /FAILED/);
  assert.match(before.out, /fail 1/, 'it failed because the test failed, not because npm was missing');

  const run = await fl(['run', 'Fix the failing slugify test', '--harness', 'claude', '--plain']);
  assert.equal(run.code, 0, run.out + run.err);
  const id = run.out.match(/(run-[\w-]+|\d{8}-[\w-]+)/)?.[1] ?? run.out.match(/keep (\S+)/)?.[1];
  assert.ok(id, run.out);
  assert.match(run.out, /verify\s+passed/);

  const runs = await fl(['runs']);
  assert.match(runs.out, new RegExp(id!));
  const show = await fl(['show', id!]);
  assert.equal(show.code, 0);
  assert.match(show.out, /passed/);
  assert.match(readFileSync(join(repo, 'slug.js'), 'utf8'), /replace\(\/ \/g/, 'nothing merged before keep');

  const keep = await fl(['keep', id!]);
  assert.equal(keep.code, 0, keep.err);
  assert.match(readFileSync(join(repo, 'slug.js'), 'utf8'), /a-z0-9/);
  const after = await fl(['verify']);
  assert.equal(after.code, 0, after.out);
  const again = await fl(['drop', id!]);
  assert.equal(again.code, 1);
  assert.match(again.err, /already kept/);
  assert.equal((await fl(['show', 'no-such-run'])).code, 1);
});

test('trust, drafts, profiles, learn and usage', async () => {
  const trust = await fl(['trust']);
  assert.equal(trust.code, 0);
  assert.match(trust.out, /Nothing to trust/);
  assert.match((await fl(['drafts'])).out, /No drafts waiting/);
  const p = await fl(['profiles', '--json']);
  assert.equal(p.code, 0);
  assert.ok('claude' in JSON.parse(p.out));
  assert.equal((await fl(['profiles', 'init'])).code, 0);
  assert.ok(existsSync(join(home, '.kaizen', 'profiles.json')));
  assert.equal((await fl(['profiles', 'init'])).code, 1, 'never overwrites without --force');
  const learn = await fl(['learn', '--json']);
  assert.equal(learn.code, 0, learn.err);
  JSON.parse(learn.out);
  const usage = await fl(['usage', '--json']);
  assert.ok(Array.isArray(JSON.parse(usage.out)));
});

test('skills, mods, automations, devices, nodes, agents, link and kai', async () => {
  assert.equal((await fl(['skills', 'list'])).code, 0);
  assert.equal((await fl(['skills', 'check'])).code, 0);
  assert.equal((await fl(['mods', 'list'])).code, 0);
  assert.equal((await fl(['automations', 'list'])).code, 0);
  assert.match((await fl(['devices'])).out, /No paired phones/);
  assert.match((await fl(['nodes'])).out, /No linked nodes/);
  assert.match((await fl(['unlink', 'ghost'])).out, /No node named ghost/);
  assert.match((await fl(['agents', 'remove', 'ghost'])).out, /was not added/);
  const link = await fl(['link', 'vps', 'http://203.0.113.5:4317']);
  assert.equal(link.code, 1);
  assert.match(link.err, /https/, 'a token is never sent in the clear');
  const kai = await fl(['kai', 'happy']);
  assert.equal(kai.code, 0);
  assert.match(kai.out, /happy/);
});

test('serve: the web API refuses without the token and answers with it', async () => {
  const port = 43000 + Math.floor(Math.random() * 1000);
  const { proc } = await flUntil(['serve', '--port', String(port)], /token/);
  try {
    const base = `http://127.0.0.1:${port}`;
    assert.equal((await fetch(`${base}/api/runs`)).status, 401);
    const token = readFileSync(join(repo, '.kaizen', 'serve-token'), 'utf8').trim();
    const r = await fetch(`${base}/api/runs`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(r.status, 200);
    const runs = (await r.json()) as Array<{ status: string }>;
    assert.ok(runs.some((x) => x.status === 'kept'), 'the run kept above is listed');
    assert.equal((await fetch(`${base}/api/doctor`, { headers: { authorization: `Bearer ${token}` } })).status, 200);
  } finally {
    proc.kill();
  }
});

test('llama.cpp from the command line: find models, serve one, detect it, test it, route through it', async () => {
  const models = await fl(['local', 'models']);
  assert.equal(models.code, 0, models.err);
  assert.match(models.out, /tiny-0\.5b-Q4_K_M .*0\.5B · Q4_K_M · qwen2/);

  const port = 44000 + Math.floor(Math.random() * 1000);
  const { proc, out } = await flUntil(['local', 'serve', 'tiny', '--port', String(port)], /Serving/);
  const url = `http://127.0.0.1:${port}/v1`;
  try {
    assert.match(out(), new RegExp(`Serving tiny-0\\.5b-Q4_K_M at ${url.replace(/\./g, '\\.')}`));
    const local = await fl(['local'], { env: { KAIZEN_LOCAL_ENDPOINTS: url } });
    assert.match(local.out, /tiny-0\.5b-Q4_K_M/);
    const t = await fl(['local', 'test', '--port', String(port)]);
    assert.equal(t.code, 0, t.out + t.err);
    assert.match(t.out, /Quick work \(chat, routing, classifying\): tiny-0\.5b-Q4_K_M/);
    // route now uses the tested model as the small rung; no big rung (no key), so it settles locally.
    const r = await fl(['local', 'route', 'Correct the typo in the README', '--json']);
    assert.equal(r.code, 0, r.err);
    const j = JSON.parse(r.out) as { ladder: string[]; results: Array<{ kind: string; answer: string; costUsd: number }> };
    assert.deepEqual(j.ladder, ['tiny-0.5b-Q4_K_M']);
    assert.deepEqual(j.results.map((x) => [x.kind, x.answer]), [['classify', 'mechanical'], ['route', 'local'], ['difficulty', 'light']]);
    assert.ok(j.results.every((x) => x.costUsd === 0));
    const plan = await fl(['local', 'plan', 'Correct the typo in the README', '--json']);
    assert.equal(plan.code, 0, plan.err);
    assert.deepEqual(JSON.parse(JSON.parse(plan.out).results[0].answer), ['Correct the typo', 'Review the diff']);
    const th = await fl(['local', 'thresholds']);
    assert.equal(th.code, 0);
    assert.match(th.out, /labelled small-model answers/);
  } finally {
    proc.kill();
  }
  const gone = await fl(['local', 'serve', 'nothing-like-this']);
  assert.equal(gone.code, 1);
  assert.match(gone.err, /No single GGUF model matches/);
});

test('local test discovers configured endpoints and non-default URL and port flags', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ellery-local-config-'));
  mkdirSync(join(cwd, '.kaizen'));
  writeFileSync(join(cwd, '.kaizen', 'config.json'), JSON.stringify({
    local: { endpoints: { configured: 'http://127.0.0.1:8091/v1' } },
  }));
  const mock = `globalThis.fetch = async (url) => {
    const port = new URL(url).port;
    return ['8089', '8090', '8091'].includes(port) && url.endsWith('/v1/models')
      ? Response.json({data: [{id: 'fixture-' + port, owned_by: 'llamacpp'}]})
      : new Response('', {status: 404});
  };`;
  // Select a nonexistent model so this checks discovery without running model probes.
  const result = await fl(['local', 'test', 'missing', '--port', '8089', '--url', 'http://127.0.0.1:8090/'], {
    cwd, env: { NODE_OPTIONS: `--import=data:text/javascript;base64,${Buffer.from(mock).toString('base64')}`, KAIZEN_HOME: cwd },
  });
  assert.equal(result.code, 0, result.err);
  for (const port of [8089, 8090, 8091]) {
    assert.ok(result.out.includes(`llama.cpp at http://127.0.0.1:${port}/v1: fixture-${port}`), result.out);
  }
});

test('local plan honors a zero latency limit and rejects invalid budget flags', async () => {
  const plan = ['local', 'plan', 'Correct a typo', '--small', 'http://127.0.0.1:1', '--small-model', 'tiny', '--json'];
  const limited = await fl([...plan, '--latency-ms', '0']);
  assert.equal(limited.code, 0, limited.err);
  assert.equal(JSON.parse(limited.out).results[0].rung, 'rules');
  assert.deepEqual(JSON.parse(limited.out).results.map((r: { limited?: string; calls: number }) => [r.limited, r.calls]), [['latency', 0]]);
  const invalid = await fl([...plan, '--budget', 'NaN']);
  assert.equal(invalid.code, 1);
  assert.match(invalid.err, /--budget needs a nonnegative dollar amount/);
});

test('local route escalates from a wrong small model to a bigger one and records the lesson', async () => {
  const p1 = 45000 + Math.floor(Math.random() * 500);
  const small = await flUntil(['local', 'serve', 'tiny', '--port', String(p1)], /Serving/, { env: { FAKE_LLAMA_WRONG: 'banana' } });
  const big = await flUntil(['local', 'serve', 'tiny', '--port', String(p1 + 1)], /Serving/);
  try {
    const r = await fl(['local', 'route', 'The login test fails with a null pointer', '--small', `http://127.0.0.1:${p1}`, '--big', `http://127.0.0.1:${p1 + 1}`, '--json']);
    assert.equal(r.code, 0, r.err);
    const j = JSON.parse(r.out) as { results: Array<{ kind: string; answer: string; rung: string; steps: Array<{ escalated?: string }> }> };
    const c = j.results.find((x) => x.kind === 'classify')!;
    assert.equal(c.answer, 'debug');
    assert.match(c.rung, /@big$/);
    assert.equal(c.steps[0]!.escalated, 'invalid answer');
  } finally {
    small.proc.kill();
    big.proc.kill();
  }
});

test('bench: the agent bench with stand-ins, and the cascade bench', async () => {
  const b = await fl(['bench', '--dry-run', '--k', '1', '--tasks', 'slugify', '--retries', '0'], { timeoutMs: 120_000 });
  assert.equal(b.code, 0, b.out + b.err);
  assert.match(b.out, /Report: /);
  const c = await fl(['bench', '--cascade', '--k', '2']);
  assert.equal(c.code, 0, c.err);
  for (const s of ['small-only', 'small-vote', 'big-only', 'adaptive', 'adaptive-learned']) assert.match(c.out, new RegExp(`\\| ${s} \\|`));
  assert.match(c.out, new RegExp(`Saved ${join(home, 'bench-results').replace(/[\\.]/g, '\\$&')}`));
});
