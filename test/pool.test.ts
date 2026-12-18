import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { request } from 'node:https';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { clearNodeCache, listNodes, nodeInfo, pairNode } from '../src/node/client.js';
import { decode, encode } from '../src/node/discover.js';
import { busy, localResources, placePart, room, type Resources } from '../src/node/pool.js';
import { ensureWorkspace, nodeRoutes } from '../src/node/serve.js';
import { codeKey, newCode, normalCode, PAIR_TRIES, pairWith, revokeHub, startShare } from '../src/node/tunnel.js';

const R = (o: Partial<Resources> = {}): Resources => ({ cores: 8, cpuPct: 10, memGb: 16, freeGb: 8, ...o });

async function shared() {
  process.env.KAIZEN_HOME = mkdtempSync(join(tmpdir(), 'kz-pool-'));
  clearNodeCache();
  const dir = mkdtempSync(join(tmpdir(), 'kz-share-'));
  await ensureWorkspace(dir);
  const s = await startShare(nodeRoutes(dir), { port: 0, host: '127.0.0.1', beacon: false });
  return { s, at: { id: s.id, host: '127.0.0.1', port: s.port } };
}

test('pairing: the code links once, the key is stored privately, and the node then answers through its tunnel', async () => {
  const { s, at } = await shared();
  try {
    const { code } = s.pair();
    const info = await pairNode('pc', at, code.toLowerCase().replace('-', ' '));
    assert.equal(info.platform, process.platform);
    assert.ok(info.abilities?.resources?.cores);
    const file = join(process.env.KAIZEN_HOME!, 'nodes.json');
    assert.equal(statSync(file).mode & 0o777, 0o600);
    const saved = JSON.parse(readFileSync(file, 'utf8')).nodes[0];
    assert.equal(saved.token, '', 'no serve token travels or is stored');
    const [node] = await listNodes();
    assert.match(node!.url, /^http:\/\/127\.0\.0\.1:/);
    // The loopback door refuses other programs on this computer.
    assert.equal((await fetch(`${node!.url}/api/node/info`)).status, 401);
    // Only node routes exist behind it.
    assert.equal((await fetch(`${node!.url}/api/projects`, { headers: { authorization: `Bearer ${node!.token}` } })).status, 404);
    await assert.rejects(pairWith(at, code), /Wrong or expired/, 'one use');
  } finally { await s.close(); }
});

test('a wrong code is refused, five tries close it, and a revoked hub is shut out', async () => {
  const { s, at } = await shared();
  try {
    await assert.rejects(pairWith(at, newCode()), /Wrong or expired/, 'nothing is open before pair()');
    const { code } = s.pair();
    for (let i = 0; i < PAIR_TRIES; i++) await assert.rejects(pairWith(at, newCode()), /Wrong or expired/);
    await assert.rejects(pairWith(at, code), /Wrong or expired/, 'closed after too many tries');
    await pairNode('pc', at, s.pair().code);
    const [node] = await listNodes();
    assert.ok(await nodeInfo(node!));
    assert.equal(await revokeHub(node!.tunnel!.hub), true);
    clearNodeCache();
    assert.equal(await nodeInfo(node!), undefined);
  } finally { await s.close(); }
});

test('plain HTTP and ordinary TLS get nothing', async () => {
  const { s, at } = await shared();
  try {
    const plain = await new Promise<string>((ok) => {
      const c = connect(at.port, at.host, () => c.write('GET /api/node/info HTTP/1.1\r\nHost: x\r\n\r\n'));
      let out = '';
      c.on('data', (d) => { out += d.toString('latin1'); });
      c.on('close', () => ok(out));
      c.on('error', () => ok(out));
    });
    assert.doesNotMatch(plain, /HTTP\/1\.1 200|harnesses/);
    await assert.rejects(new Promise((ok, fail) => { request({ host: at.host, port: at.port, rejectUnauthorized: false, agent: false }, ok).on('error', fail).end(); }));
  } finally { await s.close(); }
});

test('codes: easy to read, forgiving to type, different key per device', () => {
  assert.match(newCode(), /^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/);
  assert.equal(normalCode('o1il-0 ab'), '01110AB');
  assert.notDeepEqual(codeKey('AAAAA-AAAAA', 'a'), codeKey('AAAAA-AAAAA', 'b'));
});

test('announcements are checked before they are believed', () => {
  const a = { id: '0123456789abcdef', name: 'pc<script>', platform: 'win32', port: 4327, pairing: true };
  assert.deepEqual(decode(encode(a), '10.0.0.2'), { ...a, name: 'pcscript', host: '10.0.0.2' });
  assert.equal(decode(Buffer.from('nope'), 'x'), undefined);
  assert.equal(decode(encode({ ...a, port: 99999 }), 'x'), undefined);
  assert.equal(decode(Buffer.alloc(2000, 'a'), 'x'), undefined);
});

test('placement: home first, then the roomiest machine that has the agent', async () => {
  const nodes = [
    { name: 'small', harnesses: ['claude'], resources: R({ cores: 4 }), running: 0 },
    { name: 'big', harnesses: ['codex'], resources: R({ cores: 32 }), running: 0 },
    { name: 'old', harnesses: ['claude'], running: 0 },
  ];
  assert.equal(placePart({}, { resources: R(), running: 0 }, nodes), undefined, 'idle here: stay');
  assert.equal(placePart({}, { resources: R({ cpuPct: 95 }), running: 2 }, nodes), 'big');
  assert.equal(placePart({ harness: 'claude' }, { resources: R({ cpuPct: 95 }), running: 2 }, nodes), 'small');
  assert.equal(placePart({ harness: 'hermes' }, { resources: R({ cpuPct: 95 }), running: 2 }, nodes), undefined);
  assert.equal(placePart({}, { resources: R({ cpuPct: 95 }), running: 2 }, [{ ...nodes[0]!, resources: R({ cpuPct: 99 }) }]), undefined, 'busy there too');
  assert.equal(room(R({ freeGb: 0.5 }), 0), 0, 'no memory, no room');
  assert.equal(busy(R({ cpuPct: 99 }), 0), false, 'the first part always runs here');
  assert.ok((await localResources()).cores > 0);
});
