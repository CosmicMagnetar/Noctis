import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { claimPairing, createPairing } from '../src/daemon/devices.js';
import { test } from 'node:test';
import { escapeCmdArg, spawnSpec } from '../src/core/exec.js';
import { CSP, createApp, projectId } from '../src/daemon/app.js';
import { createHandler } from '../src/daemon/server.js';

function repo(name: string): string {
  const r = mkdtempSync(join(tmpdir(), `kz-${name}-`));
  execFileSync('git', ['init', '-q'], { cwd: r });
  writeFileSync(join(r, 'package.json'), JSON.stringify({ name, scripts: { test: 'node -e 0' } }));
  return r;
}

async function serve(main: string): Promise<{ base: string; server: Server }> {
  const handler = createApp(main, 'tok', (r) => createHandler(r, 'tok'));
  const server = createServer((q, s) => void handler(q, s));
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  return { base: `http://127.0.0.1:${(server.address() as { port: number }).port}`, server };
}

test('the app loads its scripts and styles under a strict content policy', async () => {
  const old = process.env.KAIZEN_HOME;
  process.env.KAIZEN_HOME = mkdtempSync(join(tmpdir(), 'kz-apphome-'));
  const { base, server } = await serve(repo('main'));
  try {
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('content-security-policy'), CSP);
    assert.match(CSP, /script-src 'self';/);
    assert.doesNotMatch(CSP, /unsafe-inline/);
    const html = await page.text();
    assert.doesNotMatch(html, /<script(?![^>]*\ssrc=)[^>]*>/i, 'no inline scripts');
    assert.doesNotMatch(html, /<style\b|\sstyle\s*=/i, 'no inline styles');
    for (const id of ['id="view-team"', 'id="board"', 'id="side"', 'id="setup"', 'id="m-talk"']) assert.ok(html.includes(id), id);
    assert.match((await fetch(`${base}/app.css`)).headers.get('content-type') ?? '', /text\/css/);
    const js = await (await fetch(`${base}/app.js`)).text();
    assert.doesNotThrow(() => new Function(js));
    assert.doesNotMatch(js, /style="/, 'the script never writes inline style attributes either');
    assert.match(html, /<link[^>]+href="\/?result\.css"/);
    assert.match(html, /<script[^>]+src="\/?result\.js"/);
    const resultCss = await fetch(`${base}/result.css`);
    assert.equal(resultCss.status, 200);
    assert.match(resultCss.headers.get('content-type') ?? '', /text\/css/);
    const resultScript = await fetch(`${base}/result.js`);
    assert.equal(resultScript.status, 200);
    assert.match(resultScript.headers.get('content-type') ?? '', /javascript/);
    const resultJs = await resultScript.text();
    assert.doesNotThrow(() => new Function(resultJs));
    assert.doesNotMatch(resultJs, /\sstyle\s*=/i);
    // The phone script and service worker live under the same policy.
    const phone = await (await fetch(`${base}/phone.js`)).text();
    assert.doesNotMatch(phone, /style="/, 'nor does the phone script');
    assert.equal((await fetch(`${base}/sw.js`)).headers.get('content-security-policy'), CSP);
    const kai = (await (await fetch(`${base}/kai.json`)).json()) as { rows: Array<{ state: string; frames: number }>; emote: Record<string, string> };
    assert.ok(kai.rows.length >= 8 && kai.emote.thinking);
    assert.equal((await fetch(`${base}/api/projects`)).status, 401);
    const pluginsUrl = `${base}/api/plugins`;
    assert.equal((await fetch(pluginsUrl)).status, 401);
    const pluginDir = join(process.env.KAIZEN_HOME!, 'mods', 'local-review');
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(join(pluginDir, 'kaizen-mod.json'), JSON.stringify({
      name: 'local-review', version: '1.0.0', description: 'Local review',
      mcp: { review: { command: 'local-review-private-command', env: { TEST_TOKEN: 'private-token' } } },
    }));
    const response = await fetch(pluginsUrl, { headers: { authorization: 'Bearer tok' } });
    assert.equal(response.status, 200);
    const catalog = await response.text();
    assert.doesNotMatch(catalog, /local-review-private-command|TEST_TOKEN|private-token/);
    assert.deepEqual(JSON.parse(catalog), {
      components: ['skills', 'commands', 'hooks', 'mcp', 'panel'],
      nativeTargets: ['claude', 'codex', 'opencode'],
      plugins: [{ name: 'local-review', version: '1.0.0', description: 'Local review', changed: true, installed: [], components: ['mcp'], requiresApproval: true }],
    });
    const launch = await fetch(`${base}/launch?token=local-only`, { redirect: 'manual' });
    assert.equal(launch.status, 302);
    assert.equal(launch.headers.get('location'), 'https://noctis-launch.vercel.app/');
    const other = await fetch(`${base}/../etc/passwd`);
    assert.equal(other.status, 404, 'only the three UI files are served');
    assert.doesNotMatch(await other.text(), /root:/);
  } finally {
    server.close();
    if (old === undefined) delete process.env.KAIZEN_HOME;
    else process.env.KAIZEN_HOME = old;
  }
});

test('several projects in one server: add, list, and each request goes to its own project', async () => {
  const old = process.env.KAIZEN_HOME;
  process.env.KAIZEN_HOME = mkdtempSync(join(tmpdir(), 'kz-apphome-'));
  const main = repo('main');
  const second = repo('second');
  const { base, server } = await serve(main);
  const h = (extra: Record<string, string> = {}) => ({ authorization: 'Bearer tok', 'content-type': 'application/json', ...extra });
  try {
    const list0 = (await (await fetch(`${base}/api/projects`, { headers: h() })).json()) as Array<{ id: string; current: boolean }>;
    assert.equal(list0.length, 1);
    assert.equal(list0[0]!.current, true);
    const bad = await fetch(`${base}/api/projects`, { method: 'POST', headers: h(), body: JSON.stringify({ path: tmpdir() }) });
    assert.equal(bad.status, 400);
    const added = (await (await fetch(`${base}/api/projects`, { method: 'POST', headers: h(), body: JSON.stringify({ path: second }) })).json()) as { id: string; name: string; path: string };
    assert.equal(added.id, projectId(added.path));
    assert.match(added.name, /^kz-second-/);
    const list = (await (await fetch(`${base}/api/projects`, { headers: h() })).json()) as Array<{ name: string; path: string }>;
    assert.equal(list.length, 2);

    // The settings endpoint is per project: switching auto-start in one leaves the other alone.
    await fetch(`${base}/api/settings`, { method: 'POST', headers: h({ 'x-kaizen-project': added.id }), body: JSON.stringify({ approve: 'auto' }) });
    const s2 = (await (await fetch(`${base}/api/settings`, { headers: h({ 'x-kaizen-project': added.id }) })).json()) as { approve: string };
    const s1 = (await (await fetch(`${base}/api/settings`, { headers: h() })).json()) as { approve: string };
    assert.deepEqual([s1.approve, s2.approve], ['ask', 'auto']);
    assert.match(readFileSync(join(added.path, '.kaizen', 'config.json'), 'utf8'), /"approve": "auto"/);
    assert.equal((await fetch(`${base}/api/settings`, { headers: h({ 'x-kaizen-project': 'nope' }) })).status, 404);

    // Machines never send their tokens back to the page; setup is remembered.
    assert.deepEqual(await (await fetch(`${base}/api/nodes`, { headers: h() })).json(), []);
    assert.deepEqual(await (await fetch(`${base}/api/setup`, { headers: h() })).json(), { done: false });
    await fetch(`${base}/api/setup`, { method: 'POST', headers: h(), body: '{}' });
    assert.deepEqual(await (await fetch(`${base}/api/setup`, { headers: h() })).json(), { done: true });
  } finally {
    server.close();
    if (old === undefined) delete process.env.KAIZEN_HOME;
    else process.env.KAIZEN_HOME = old;
  }
});

test('Windows: npm .cmd shims go through cmd.exe with every argument escaped, like cross-spawn', () => {
  assert.equal(escapeCmdArg('hello world'), '^"hello^ world^"');
  assert.equal(escapeCmdArg('a "quoted" & | thing'), '^"a^ \\^"quoted\\^"^ ^&^ ^|^ thing^"');
  assert.equal(escapeCmdArg('C:\\path\\'), '^"C:\\path\\\\^"', 'a trailing backslash cannot escape the closing quote');
  assert.equal(escapeCmdArg('x', true), '^^^"x^^^"', 'node_modules/.bin shims are parsed twice, so escaped twice');
  const s = spawnSpec('claude', ['-p', 'fix it & del *'], 'win32', () => 'C:\\Users\\me\\AppData\\Roaming\\npm\\claude.cmd');
  assert.match(s.file, /cmd(\.exe)?$/i);
  assert.equal(s.args.slice(0, 3).join(' '), '/d /s /c');
  assert.match(s.args[3]!, /claude\.cmd \^"-p\^" \^"fix\^ it\^ \^&\^ del\^ \^\*\^"/);
  assert.equal(s.options.windowsVerbatimArguments, true);
  assert.deepEqual(spawnSpec('codex', ['exec'], 'win32', () => 'C:\\tools\\codex.exe'), { file: 'C:\\tools\\codex.exe', args: ['exec'], options: {} }, '.exe needs no shell');
  assert.deepEqual(spawnSpec('git', ['status'], 'darwin'), { file: 'git', args: ['status'], options: {} });
});

test('a paired phone can answer a live approval only once and only in its project', { timeout: 15_000, skip: process.platform === 'win32' }, async () => {
  const old = process.env.KAIZEN_HOME;
  const oldPath = process.env.PATH;
  const home = mkdtempSync(join(tmpdir(), 'ellery-direct-home-'));
  process.env.KAIZEN_HOME = home;
  const bin = join(home, 'bin');
  mkdirSync(bin);
  symlinkSync(resolve('test/fixtures/replay-claude-session.mjs'), join(bin, 'claude'));
  process.env.PATH = bin + delimiter + oldPath;
  const main = repo('direct');
  const { base, server } = await serve(main);
  const headers = (token = 'tok', project?: string) => ({
    authorization: `Bearer ${token}`, 'content-type': 'application/json',
    ...(project ? { 'x-kaizen-project': project } : {}),
  });
  const post = (path: string, body: object, token?: string, project?: string) => fetch(base + path, {
    method: 'POST', headers: headers(token, project), body: JSON.stringify(body),
  });
  let id: string | undefined;
  try {
    const pairing = await createPairing();
    const phone = await claimPairing(pairing.code, 'Fixture phone');
    const second = await (await post('/api/projects', { path: repo('other') })).json() as { id: string };
    assert.equal((await post('/api/direct', { harness: 'claude' }, phone.token)).status, 403);
    const opened = await post('/api/direct', { harness: 'claude' });
    assert.equal(opened.status, 201, opened.status === 201 ? undefined : await opened.text());
    id = (await opened.json() as { id: string }).id;
    assert.equal((await post(`/api/direct/${id}`, { action: 'send', text: 'ask permission' })).status, 200);
    let request: { id: string; kind: string } | undefined;
    for (let i = 0; !request && i < 30; i++) {
      const inbox = await (await fetch(base + '/api/inbox', { headers: headers(phone.token) })).json() as { approvals: Array<{ id: string; kind: string }> };
      request = inbox.approvals[0];
      if (!request) await delay(20);
    }
    assert.equal(request?.kind, 'command');
    const body = { id: request!.id, action: 'refuse' };
    assert.equal((await post('/api/direct/answer', body, 'bad-token')).status, 401);
    assert.equal((await post('/api/direct/answer', body, 'tok', second.id)).status, 404);
    assert.equal((await post('/api/direct/answer', { ...body, action: 'text', text: 'allow' }, phone.token)).status, 400);
    const responses = await Promise.all([post('/api/direct/answer', body, phone.token), post('/api/direct/answer', body, phone.token)]);
    assert.deepEqual(responses.map((response) => response.status).sort(), [200, 404]);
    const inbox = await (await fetch(base + '/api/inbox', { headers: headers(phone.token) })).json() as { approvals: unknown[] };
    assert.deepEqual(inbox.approvals, []);
    const events = await (await fetch(base + `/api/direct/${id}`, { headers: headers() })).json() as { cursor: number; events: unknown[] };
    assert.ok(events.events.length);
    const next = await (await fetch(base + `/api/direct/${id}?after=${events.cursor}`, { headers: headers() })).json() as { events: Array<{ sequence: number }> };
    assert.ok(next.events.every((event) => event.sequence > events.cursor));
  } finally {
    if (id) await post(`/api/direct/${id}`, { action: 'close' });
    server.close();
    if (old === undefined) delete process.env.KAIZEN_HOME;
    else process.env.KAIZEN_HOME = old;
    process.env.PATH = oldPath;
  }
});
