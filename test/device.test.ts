import { createSocket } from 'node:dgram';
import { inspectAbleton } from '../src/daemon/ableton.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_CONFIG, type KaizenConfig } from '../src/core/config.js';
import { classifyTool } from '../src/core/connectors.js';
import { listDrafts } from '../src/core/drafts.js';
import { managerSystem, parseDecision } from '../src/core/manager.js';
import { orchestrate } from '../src/core/orchestrate.js';
import { createHandler } from '../src/daemon/server.js';
import {
  asString, decodePowershell, deviceCommand, deviceSpec, deviceTools, DeviceServer, isTrusted, powershellAllowed, sendKeysText, type Cmd,
} from '../src/daemon/device.js';
import { appDirs, scanAbilities, scanApps, summarizeAbilities } from '../src/node/abilities.js';
import { clearNodeCache, linkNode, listNodes, nodesSummary } from '../src/node/client.js';
import { ensureWorkspace } from '../src/node/serve.js';

const FAKE_BIN = resolve(process.cwd(), 'test', 'fixtures', 'bin');

function touch(path: string, dir = false): void {
  mkdirSync(dir ? path : dirname(path), { recursive: true });
  if (!dir) writeFileSync(path, '');
}

// ---- abilities ----

test('the app scan reads names only, one folder deep, per OS; uninstallers and missing folders are skipped', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kz-apps-'));
  const mac = join(root, 'Applications');
  touch(join(mac, 'Safari.app'), true);
  touch(join(mac, 'TextEdit.app', 'Contents', 'secret.txt')); // inside a bundle: never read
  touch(join(mac, 'Utilities', 'Terminal.app'), true);
  touch(join(mac, 'Utilities', 'Deep', 'Hidden.app'), true); // two levels down: not scanned
  touch(join(mac, 'notes.txt'));
  assert.deepEqual(await scanApps('darwin', [mac, join(root, 'missing')]), ['Safari', 'Terminal', 'TextEdit']);

  const start = join(root, 'Start Menu', 'Programs');
  touch(join(start, 'Notepad.lnk'));
  touch(join(start, 'Microsoft Office', 'Word.lnk'));
  touch(join(start, 'Zoom', 'Uninstall Zoom.lnk'));
  touch(join(start, 'Docs.url'));
  touch(join(start, 'desktop.ini'));
  assert.deepEqual(await scanApps('win32', [start]), ['Docs', 'Notepad', 'Word']);

  const lin = join(root, 'applications');
  touch(join(lin, 'firefox.desktop'));
  assert.deepEqual(await scanApps('linux', [lin]), ['firefox']);

  // Windows folders are built with backslashes whatever machine builds them.
  const win = appDirs('win32', { ProgramData: 'C:\\ProgramData', APPDATA: 'C:\\Users\\k\\AppData\\Roaming' }, 'C:\\Users\\k');
  assert.deepEqual(win, ['C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs', 'C:\\Users\\k\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs']);
  assert.ok(appDirs('darwin', {}, '/Users/k').includes('/Users/k/Applications'));
});

test('abilities: OS, always-on, computer use (agent or OS scripting), local models and connectors', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kz-ab-'));
  touch(join(root, 'Notes.app'), true);
  const mac = await scanAbilities({
    platform: 'darwin', harnesses: ['claude', 'codex'], device: { alwaysOn: true, computerUseAgent: 'claude' }, dirs: [root],
    connectors: ['gmail'], localModels: ['qwen3:4b'], which: async (b) => (['osascript', 'shortcuts'].includes(b) ? `/usr/bin/${b}` : undefined),
  });
  assert.deepEqual(mac, {
    os: 'darwin', alwaysOn: true, apps: ['Notes'], localModels: ['qwen3:4b'], connectors: ['gmail'],
    computerUse: [{ tool: 'agent:claude', kind: 'agent' }, { tool: 'osascript', kind: 'scripting' }, { tool: 'shortcuts', kind: 'scripting' }],
  });
  const text = summarizeAbilities(mac);
  assert.match(text, /device: darwin, always on/);
  assert.match(text, /computer use: agent:claude, osascript, shortcuts/);
  assert.match(text, /apps: Notes/);
  assert.match(text, /local models: qwen3:4b/);

  // A computer-use agent that is not installed is not advertised; Windows offers PowerShell.
  const win = await scanAbilities({ platform: 'win32', harnesses: ['codex'], device: { computerUseAgent: 'claude' }, dirs: [], connectors: [], localModels: [], which: async (b) => (b === 'powershell.exe' ? 'C:\\Windows\\powershell.exe' : undefined) });
  assert.deepEqual(win.computerUse, [{ tool: 'powershell.exe', kind: 'scripting' }]);
  assert.equal(win.alwaysOn, false);
  assert.match(summarizeAbilities({ ...win, computerUse: [] }), /computer use: none/);
});

// ---- the device server ----

test('device tools are sorted read or act exactly as the gate sorts them', () => {
  for (const platform of ['darwin', 'win32'] as const) {
    const s = new DeviceServer({ node: 'mac', platform, draftsDir: tmpdir() }, () => {});
    for (const t of deviceTools(platform)) assert.equal(s.kind(t.name), classifyTool(t), t.name);
    assert.deepEqual(['screenshot', 'list_apps', 'list_windows', 'read_file'].map((n) => s.kind(n)), ['read', 'read', 'read', 'read']);
    assert.deepEqual(['open_app', 'type_text', 'click'].map((n) => s.kind(n)), ['act', 'act', 'act']);
  }
  assert.ok(deviceTools('darwin').some((t) => t.name === 'run_shortcut'));
  assert.ok(!deviceTools('darwin').some((t) => t.name === 'run_powershell'));
  assert.ok(deviceTools('win32').some((t) => t.name === 'run_powershell'));
  assert.equal(new DeviceServer({ node: 'pc', platform: 'win32', draftsDir: tmpdir() }, () => {}).kind('run_powershell'), 'act');
});

test('macOS commands: open, type and click through osascript; strings are escaped', () => {
  assert.deepEqual(deviceCommand('open_app', { app: 'TextEdit', file: '/tmp/a b.txt' }, 'darwin'), [{ file: 'open', args: ['-a', 'TextEdit', '/tmp/a b.txt'] }]);
  assert.deepEqual(deviceCommand('screenshot', {}, 'darwin', { shot: '/tmp/s.png' }), [{ file: 'screencapture', args: ['-x', '-t', 'png', '/tmp/s.png'] }]);
  const typed = deviceCommand('type_text', { app: 'Notes', text: 'say "hi"\\now\nline 2' }, 'darwin') as Cmd[];
  assert.equal(typed[0]!.file, 'osascript');
  assert.equal(typed[0]!.args[1], 'tell application "Notes" to activate');
  assert.equal(typed[0]!.args[5], 'tell application "System Events" to keystroke "say \\"hi\\"\\\\now" & return & "line 2"');
  assert.equal(asString('a"b'), '"a\\"b"');
  assert.match((deviceCommand('click', { app: 'Finder', x: 10.4, y: 20 }, 'darwin') as Cmd[])[0]!.args[5]!, /click at \{10, 20\}/);
  assert.deepEqual(deviceCommand('run_shortcut', { name: 'Resize Photos', input: '/tmp/p' }, 'darwin'), [{ file: 'shortcuts', args: ['run', 'Resize Photos', '--input-path', '/tmp/p'] }]);
  assert.match(deviceCommand('run_powershell', { command: 'Get-Date' }, 'darwin') as string, /Windows only/);
  assert.match(deviceCommand('click', { app: 'Finder', x: -1, y: 2 }, 'darwin') as string, /needs/);
  assert.match(deviceCommand('open_app', {}, 'darwin') as string, /needs "app"/);
  assert.match(deviceCommand('type_text', { app: 'x', text: 'y' }, 'linux') as string, /not supported on linux/);
});

test('Windows commands: PowerShell as -EncodedCommand, single-quoted literals, SendKeys escaped, an allowlist for run_powershell', () => {
  const open = deviceCommand('open_app', { app: "O'Neil App", file: 'C:\\Users\\k\\My Report.docx' }, 'win32') as Cmd[];
  assert.equal(open[0]!.file, 'powershell.exe');
  assert.deepEqual(open[0]!.args.slice(0, 5), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand']);
  assert.equal(decodePowershell(open[0]!), `Start-Process -FilePath 'O''Neil App' -ArgumentList '"C:\\Users\\k\\My Report.docx"'`);

  const typed = decodePowershell((deviceCommand('type_text', { app: 'Notepad', text: 'a+b (c)\nnext' }, 'win32') as Cmd[])[0]!);
  assert.match(typed, /AppActivate\('Notepad'\)/);
  assert.match(typed, /SendKeys\('a\{\+\}b \{\(\}c\{\)\}\{ENTER\}next'\)/);
  assert.equal(sendKeysText('100%~^'), '100{%}{~}{^}');

  assert.match(decodePowershell((deviceCommand('click', { app: 'Paint', x: 5, y: 6 }, 'win32') as Cmd[])[0]!), /SetCursorPos\(5, 6\)/);
  assert.match(decodePowershell((deviceCommand('screenshot', {}, 'win32', { shot: 'C:\\Temp\\s.png' }) as Cmd[])[0]!), /\$bmp\.Save\('C:\\Temp\\s\.png'/);
  assert.match(decodePowershell((deviceCommand('list_windows', {}, 'win32') as Cmd[])[0]!), /MainWindowTitle/);

  assert.ok(powershellAllowed('Get-ChildItem -Path "C:\\Users\\k\\Pictures"'));
  assert.ok(powershellAllowed('get-process'));
  for (const bad of ['Remove-Item C:\\x', 'Get-Process; Remove-Item x', 'Get-Process | Stop-Process', 'Get-Content $env:USERPROFILE', 'Get-Item (Remove-Item x)', 'Get-Date > out.txt', 'Get-Date\nRemove-Item x', 'Get-Date `n'])
    assert.ok(!powershellAllowed(bad), bad);
  assert.ok(powershellAllowed('Rename-Item a.jpg b.jpg', ['Rename-Item']), 'the device can allow more cmdlets');
  assert.match(deviceCommand('run_powershell', { command: 'Remove-Item C:\\' }, 'win32') as string, /allowlisted/);
  assert.equal(decodePowershell((deviceCommand('run_powershell', { command: ' Get-Date ' }, 'win32') as Cmd[])[0]!), 'Get-Date');
  assert.match(deviceCommand('run_shortcut', { name: 'x' }, 'win32') as string, /macOS only/);
});

test('reads run at once; acts become drafts and run nothing; trusted apps pass; bad arguments are refused', async () => {
  const drafts = mkdtempSync(join(tmpdir(), 'kz-ddrafts-'));
  const apps = mkdtempSync(join(tmpdir(), 'kz-dapps-'));
  touch(join(apps, 'Notes.app'), true);
  const named = join(apps, 'brief.txt');
  writeFileSync(named, 'the brief');
  const ran: string[][] = [];
  const exec = async (file: string, args: string[]) => {
    ran.push([file, ...args]);
    if (file === 'screencapture') writeFileSync(args[args.length - 1]!, Buffer.from('PNGDATA'));
    return { code: 0, stdout: 'Finder\nNotes\n', stderr: '' };
  };
  const s = new DeviceServer({ node: 'mac', platform: 'darwin', draftsDir: drafts, trustedApps: ['notes', 'shortcut:Resize Photos'], files: [named], appDirs: [apps], planId: 'plan-1', subtaskId: 'a', title: 'Tidy' }, () => {}, exec);

  const shot = await s.call('screenshot', {});
  assert.deepEqual(shot.content[0], { type: 'image', data: Buffer.from('PNGDATA').toString('base64'), mimeType: 'image/png' });
  assert.deepEqual((await s.call('list_apps', {})).content, [{ type: 'text', text: 'Notes' }]);
  assert.match(JSON.stringify((await s.call('list_windows', {})).content), /Finder/);
  assert.deepEqual((await s.call('read_file', { path: named })).content, [{ type: 'text', text: 'the brief' }]);
  const notNamed = await s.call('read_file', { path: '/etc/hosts' });
  assert.equal(notNamed.isError, true, 'only files the person named');
  const before = ran.length;

  // An act on an untrusted app: a draft, and nothing ran.
  const r = await s.call('open_app', { app: 'TextEdit', file: '/tmp/report.txt' });
  assert.match(JSON.stringify(r.content), /Queued as draft d-[a-z0-9]+/);
  assert.equal(ran.length, before, 'nothing ran');
  const [d] = await listDrafts({ dir: drafts });
  assert.equal(d!.connector, 'device');
  assert.equal(d!.tool, 'open_app');
  assert.deepEqual(d!.args, { app: 'TextEdit', file: '/tmp/report.txt' });
  assert.equal(d!.planId, 'plan-1');
  assert.match(d!.summary, /^device@mac · open_app — name: TextEdit|^device@mac · open_app/);

  // Trusted app (case-insensitive) and a trusted Shortcut run at once.
  await s.call('type_text', { app: 'Notes', text: 'hi' });
  await s.call('run_shortcut', { name: 'Resize Photos' });
  assert.equal(ran.length, before + 2);
  assert.equal(ran.at(-2)![0], 'osascript');
  assert.deepEqual(ran.at(-1), ['shortcuts', 'run', 'Resize Photos']);
  assert.ok(!isTrusted('run_shortcut', { name: 'Delete Everything' }, ['notes', 'shortcut:Resize Photos']));

  // Bad arguments are refused up front, so no draft that could never run.
  const bad = await s.call('click', { app: 'Notes', x: 'here' });
  assert.equal(bad.isError, true);
  assert.equal((await listDrafts({ dir: drafts })).length, 1);
  const unknown = await s.call('format_disk', {});
  assert.equal(unknown.isError, true);

  // Windows: PowerShell outside the allowlist is refused, inside it is still drafted.
  const w = new DeviceServer({ node: 'pc', platform: 'win32', draftsDir: drafts }, () => {}, exec);
  assert.equal((await w.call('run_powershell', { command: 'Remove-Item C:\\Users' })).isError, true);
  assert.match(JSON.stringify((await w.call('run_powershell', { command: 'Get-ChildItem C:\\Users\\k\\Pictures' })).content), /Queued as draft/);
  assert.equal(ran.length, before + 2, 'still nothing more ran');
});

test('the MCP surface: initialize, tools/list marks acts, and the spec carries this device config', async () => {
  const out: any[] = [];
  const s = new DeviceServer({ node: 'mac', platform: 'darwin', draftsDir: tmpdir() }, (m) => out.push(m));
  await s.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  await s.handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.equal(out[0].result.serverInfo.name, 'kaizen-device:mac');
  const tools = out[1].result.tools as { name: string; description: string }[];
  assert.match(tools.find((t) => t.name === 'open_app')!.description, /Needs the person's approval/);
  assert.doesNotMatch(tools.find((t) => t.name === 'screenshot')!.description, /approval/);

  const spec = deviceSpec('mac', { trustedApps: ['Notes'] }, { draftsDir: '/d', planId: 'p', subtaskId: 'a', files: ['x'], platform: 'darwin' });
  assert.equal(spec.name, 'device');
  assert.equal(spec.command, process.execPath);
  assert.match(spec.args[0]!, /daemon[\\/]device\.js$/);
  const cfg = JSON.parse(spec.env.KAIZEN_DEVICE!);
  assert.deepEqual([cfg.node, cfg.platform, cfg.trustedApps, cfg.files, cfg.planId], ['mac', 'darwin', ['Notes'], ['x'], 'p']);
});

// ---- the manager ----

test('the manager learns device jobs and sees each node\'s abilities', async () => {
  const sys = managerSystem({ available: ['claude'], capabilities: '', inRepo: true, nodes: { names: ['mac'], text: '' } });
  assert.match(sys, /"job":"code\|task\|device"/);
  assert.match(sys, /"device" is for work in a machine's own apps and desktop/);
  const d = parseDecision(JSON.stringify({ action: 'plan', text: 'ok', subtasks: [{ id: 'a', title: 'Open report', kind: 'implement', prompt: 'open it', job: 'device', node: 'mac', files: ['~/report.txt'] }] }), { available: ['claude'], inRepo: true, nodes: { names: ['mac'], text: '' } });
  assert.equal(d.action, 'plan');
  if (d.action === 'plan') {
    assert.equal(d.subtasks[0]!.job, 'device');
    assert.equal(d.subtasks[0]!.node, 'mac');
  }
});

// ---- a device part on a node, approved from the hub ----

function hubRepo(): string {
  const r = mkdtempSync(join(tmpdir(), 'kz-hub-'));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: r });
  git('init', '-q');
  git('config', 'user.email', 't@t');
  git('config', 'user.name', 't');
  writeFileSync(join(r, 'README.md'), 'hub\n');
  writeFileSync(join(r, '.gitignore'), '.kaizen/\n');
  git('add', '-A');
  git('commit', '-qm', 'init');
  return r;
}

async function serve(handler: ReturnType<typeof createHandler>, hits?: string[]): Promise<{ url: string; server: Server }> {
  const server = createServer((q, s) => {
    hits?.push(`${q.method} ${q.url}`);
    void handler(q, s);
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, server };
}

test('a device part goes to the node, which drafts instead of acting; trusted apps pass; the hub lists and approves the draft', async () => {
  const old = { PATH: process.env.PATH, HOME: process.env.KAIZEN_HOME, REC: process.env.KAIZEN_DEVICE_RECORD, PLAT: process.env.KAIZEN_DEVICE_PLATFORM };
  const home = mkdtempSync(join(tmpdir(), 'kz-devhome-'));
  process.env.PATH = [FAKE_BIN, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter);
  process.env.KAIZEN_HOME = home;
  // Dry run: the device server writes each action's commands here instead of running them. Nothing is clicked or typed.
  const record = join(home, 'actions.jsonl');
  process.env.KAIZEN_DEVICE_RECORD = record;
  process.env.KAIZEN_DEVICE_PLATFORM = 'darwin';
  clearNodeCache();
  const servers: Server[] = [];
  try {
    // The node's own rules: Notes may be typed into without asking.
    writeFileSync(join(home, 'device.json'), JSON.stringify({ trustedApps: ['Notes'], alwaysOn: true }));
    const nodeDir = mkdtempSync(join(tmpdir(), 'kz-devnode-'));
    await ensureWorkspace(nodeDir);
    const nodeHits: string[] = [];
    const node = await serve(createHandler(nodeDir, 'node-token-123'), nodeHits);
    servers.push(node.server);
    const info = await linkNode('mac', node.url, 'node-token-123');
    assert.equal(info.abilities?.alwaysOn, true, 'the node advertises its abilities');
    assert.ok(Array.isArray(info.abilities?.apps));
    const summary = await nodesSummary(await listNodes());
    assert.match(summary.text, /device: \w+, always on/);
    assert.match(summary.text, /computer use:/);

    const repo = hubRepo();
    const config: KaizenConfig = { ...DEFAULT_CONFIG, manager: { retries: 0 } };
    const brain = { id: 'none', label: 'none', ask: async () => { throw new Error('not needed'); } };
    const plan = await orchestrate({
      repo, request: 'open the report and note it', text: 'One device part.', memory: '', config, available: new Set(['claude']), brain, nodes: await listNodes(),
      subtasks: [{ id: 'a', title: 'Open the report', kind: 'implement', harness: 'claude', job: 'device', node: 'mac', prompt: 'DEVICEJOB WRITE notes.md' }],
    });
    const a = plan.subtasks[0]!;
    assert.equal(a.status, 'passed', a.note);
    assert.match(a.note ?? '', /on mac/);
    assert.ok(!nodeHits.some((h) => /\/api\/node\/(has|bundle)/.test(h)), 'no code went over for a device part');
    assert.match(a.summary ?? '', /Queued as draft d-[a-z0-9]+/, "the node's agent was told the act is a draft");

    // Only the trusted action happened (as a dry run); the untrusted one waits.
    const done = () => readFileSync(record, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { tool: string; args: Record<string, unknown> });
    assert.deepEqual(done().map((x) => x.tool), ['type_text']);
    assert.deepEqual(done()[0]!.args, { app: 'Notes', text: 'hello' });

    // The hub's /api/drafts shows the node's draft, tagged with the node, once.
    const hub = await serve(createHandler(repo, 'hub-token'));
    servers.push(hub.server);
    const api = async (path: string, init: RequestInit = {}) => {
      const res = await fetch(`${hub.url}${path}`, { ...init, headers: { authorization: 'Bearer hub-token' } });
      return { status: res.status, body: (await res.json()) as any };
    };
    const list = await api('/api/drafts');
    assert.equal(list.status, 200);
    assert.equal(list.body.length, 1, JSON.stringify(list.body));
    const d = list.body[0];
    assert.equal(d.node, 'mac');
    assert.equal(d.connector, 'device');
    assert.equal(d.tool, 'open_app');
    assert.equal(d.planId, plan.id);
    assert.deepEqual(d.args, { app: 'TextEdit', file: '/tmp/report.txt' });

    // Approve from the hub: the node makes exactly the recorded call, on its own screen.
    const sent = await api(`/api/drafts/${d.id}/send?node=mac`, { method: 'POST' });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal(sent.body.status, 'sent', sent.body.result);
    assert.ok(nodeHits.includes(`POST /api/node/drafts/${d.id}/send`), 'approved through the node protocol');
    assert.deepEqual(done().map((x) => x.tool), ['type_text', 'open_app']);
    assert.deepEqual(done()[1]!.args, { app: 'TextEdit', file: '/tmp/report.txt' });
    assert.equal((await api('/api/drafts')).body.length, 0, 'nothing waits any more');
    // Sending twice does nothing.
    const again = await api(`/api/drafts/${d.id}/send?node=mac`, { method: 'POST' });
    assert.notEqual(again.status, 200);
    assert.equal(done().length, 2);
    // Without the node's token nothing is listed or approved.
    const res = await fetch(`${node.url}/api/node/drafts`, { headers: { authorization: 'Bearer wrong' } });
    assert.equal(res.status, 401);
    assert.ok(existsSync(join(home, 'drafts')));
  } finally {
    for (const s of servers) s.close();
    process.env.PATH = old.PATH;
    for (const [k, v] of [['KAIZEN_HOME', old.HOME], ['KAIZEN_DEVICE_RECORD', old.REC], ['KAIZEN_DEVICE_PLATFORM', old.PLAT]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    clearNodeCache();
  }
});

test('Ableton inspection is opt-in and sends only fixed scalar getters to loopback', async () => {
  const tool = 'ableton_session';
  assert.ok(!deviceTools('darwin').some((entry) => entry.name === tool));
  assert.equal(deviceTools('darwin', true).find((entry) => entry.name === tool)?.annotations?.readOnlyHint, true);
  const fixture = createSocket('udp4');
  await new Promise<void>((resolve) => fixture.bind(0, '127.0.0.1', resolve));
  const testPort = fixture.address().port;
  const replyProbe = createSocket('udp4');
  await new Promise<void>((resolve) => replyProbe.bind(0, '127.0.0.1', resolve));
  const replyPort = replyProbe.address().port;
  await new Promise<void>((resolve) => replyProbe.close(resolve));
  const commands = new Map([
    ['/live/song/get/tempo', 123.5],
    ['/live/song/get/signature_numerator', 7],
    ['/live/song/get/signature_denominator', 8],
    ['/live/song/get/is_playing', 1],
  ]);
  const received: string[] = [];
  fixture.on('message', (packet, peer) => {
    const address = packet.toString('ascii', 0, packet.indexOf(0));
    received.push(address);
    const value = commands.get(address);
    if (value === undefined) return;
    const response = Buffer.from(packet);
    const tag = response.indexOf(44);
    response[tag + 1] = Number.isInteger(value) ? 105 : 102;
    const number = Buffer.alloc(4);
    if (Number.isInteger(value)) number.writeInt32BE(value);
    else number.writeFloatBE(value);
    fixture.send(Buffer.concat([response, number]), replyPort, peer.address);
  });
  try {
    const ports = { send: testPort, reply: replyPort };
    const reading = inspectAbleton(ports);
    assert.equal(inspectAbleton(ports), reading);
    assert.deepEqual(await reading, { tempoBpm: 123.5, signatureNumerator: 7, signatureDenominator: 8, playing: true });
    assert.deepEqual(received.sort(), [...commands.keys()].sort());
  } finally {
    fixture.close();
  }
});
