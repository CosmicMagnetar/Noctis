import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { AgentSetup, signInUrl, useLocalBin, type SetupAgent } from '../src/core/agent-setup.js';
import { createApp } from '../src/daemon/app.js';

const skip = process.platform === 'win32';

/** A home and a PATH with no agents in them. */
function clean(t: TestContext): string {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'noctis-setup-')));
  const path = process.env.PATH;
  process.env.PATH = '/usr/bin:/bin';
  t.after(() => { process.env.PATH = path; rmSync(home, { recursive: true, force: true }); });
  return home;
}
/** An installer that puts a stand-in agent in ~/.local/bin. `signIn` is what the agent does when asked to sign in. */
const installer = (home: string, name: string, signIn = 'exit 0') => `#!/bin/sh
mkdir -p '${home}/.local/bin'
cat > '${home}/.local/bin/${name}' <<'AGENT'
#!/bin/sh
echo "$@" >> '${home}/asked.txt'
${signIn}
AGENT
chmod +x '${home}/.local/bin/${name}'
`;
async function ended(s: AgentSetup, agent: SetupAgent) {
  for (let i = 0; i < 200; i++) {
    const now = s.state(agent);
    if (now.step !== 'installing' && now.step !== 'signing-in') return now;
    await delay(25);
  }
  throw new Error(`still ${s.state(agent).step}`);
}

test('the button installs an agent from its own company, then signs in', { skip }, async (t) => {
  const home = clean(t);
  const asked: string[] = [];
  const s = new AgentSetup(async (url) => { asked.push(url); return installer(home, 'codex', 'echo "go to https://auth.openai.com/oauth/authorize?x=1"; sleep 1'); }, home);
  assert.deepEqual(s.state('codex'), { step: 'idle' });
  assert.deepEqual(s.start('codex', 'install'), { step: 'installing' });
  s.start('codex', 'install'); // A second press does not start a second install.
  assert.deepEqual(await ended(s, 'codex'), { step: 'done' });
  assert.deepEqual(asked, ['https://chatgpt.com/codex/install.sh']);
  assert.ok(process.env.PATH!.endsWith(join(home, '.local', 'bin')), 'agents are started by name, so the folder is on PATH');

  s.start('codex', 'sign-in');
  for (let i = 0; i < 40 && !s.state('codex').url; i++) await delay(25);
  assert.deepEqual(s.state('codex'), { step: 'signing-in', url: 'https://auth.openai.com/oauth/authorize?x=1' });
  assert.deepEqual(await ended(s, 'codex'), { step: 'done' });
  assert.equal(readFileSync(join(home, 'asked.txt'), 'utf8'), 'login\n');
});

test('a failed install says why in words and can be tried again', { skip }, async (t) => {
  const home = clean(t);
  let script = '#!/bin/sh\necho "Not enough disk space" >&2\nexit 1\n';
  const s = new AgentSetup(async () => script, home);
  s.start('claude', 'install');
  assert.match((await ended(s, 'claude')).error!, /stopped before it finished\. Not enough disk space/);
  script = '#!/bin/sh\nexit 0\n';
  s.start('claude', 'install');
  assert.match((await ended(s, 'claude')).error!, /cannot find the program/);
  script = installer(home, 'claude');
  s.start('claude', 'install');
  assert.equal((await ended(s, 'claude')).step, 'done');
});

test('a page that is not an installer is never run', { skip }, async (t) => {
  const home = clean(t);
  for (const page of ['<!doctype html><title>Hotel Wi-Fi</title>', '', `touch '${home}/ran'`]) {
    const s = new AgentSetup(async () => page, home);
    s.start('claude', 'install');
    assert.match((await ended(s, 'claude')).error!, /could not be downloaded/);
  }
  const offline = new AgentSetup(async () => { throw new Error('offline'); }, home);
  offline.start('claude', 'install');
  assert.match((await ended(offline, 'claude')).error!, /internet connection/);
  assert.equal(existsSync(join(home, 'ran')), false);
});

test('cancel ends the installer and everything it started', { skip }, async (t) => {
  const home = clean(t);
  const s = new AgentSetup(async () => `#!/bin/sh\n(sleep 1; touch '${home}/late') &\nsleep 30\n`, home);
  s.start('claude', 'install');
  await delay(300);
  s.stop('claude');
  assert.deepEqual(await ended(s, 'claude'), { step: 'idle' });
  await delay(1100);
  assert.equal(existsSync(join(home, 'late')), false);
});

test('only the company’s own sign-in page becomes a link', () => {
  assert.equal(signInUrl('claude', 'visit:\nhttps://claude.ai/oauth/authorize?code=true\nPaste'), 'https://claude.ai/oauth/authorize?code=true');
  assert.equal(signInUrl('claude', 'https://claude.ai.example.com/oauth http://claude.ai/x'), undefined);
  assert.equal(signInUrl('codex', 'https://claude.ai/oauth/authorize'), undefined);
});

test('the local program folder joins PATH once, and only when it exists', { skip }, (t) => {
  const home = clean(t);
  useLocalBin(home);
  assert.equal(process.env.PATH, '/usr/bin:/bin');
  mkdirSync(join(home, '.local', 'bin'), { recursive: true });
  useLocalBin(home);
  useLocalBin(home);
  assert.equal(process.env.PATH, `/usr/bin:/bin:${home}/.local/bin`);
});

test('installing needs the computer’s own token and a known agent', { skip }, async (t) => {
  const home = clean(t);
  const server = createServer(createApp(process.cwd(), 'owner', () => async (_q, r) => void r.writeHead(404).end(), new AgentSetup(async () => installer(home, 'claude'), home)));
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(() => server.close());
  const call = (token: string, body?: object) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/agent-setup`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  assert.equal((await call('wrong', { agent: 'claude', action: 'install' })).status, 401);
  assert.equal((await call('owner', { agent: '../x', action: 'install' })).status, 400);
  assert.equal((await call('owner', { agent: 'claude', action: 'rm' })).status, 400);
  assert.deepEqual(await (await call('owner', { agent: 'claude', action: 'install' })).json(), { claude: { step: 'installing' }, codex: { step: 'idle' } });
  for (let i = 0; i < 100; i++) { if (((await (await call('owner')).json()) as any).claude.step === 'done') return; await delay(25); }
  assert.fail('never finished');
});
