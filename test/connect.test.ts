import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseTo } from '../src/cli/connect.js';
import { createApp } from '../src/daemon/app.js';
import { agree, decideJoin, isPrivateIPv4, JOIN_TTL_MS, joinStatus, lanAddress, lanPairingLink, newKeys, nodeNameFor, pendingJoins, requestJoin, setPairNode } from '../src/daemon/connect.js';
import { claimPairing } from '../src/daemon/devices.js';
import { newPairing } from '../src/daemon/phone.js';
import { qrEncode } from '../src/daemon/qr.js';
import { parseAvahi, parseDnsSdBrowse, parseDnsSdLookup, unescapeName } from '../src/node/mdns.js';

function home(): () => void {
  const old = { home: process.env.KAIZEN_HOME, url: process.env.KAIZEN_PUBLIC_URL, ts: process.env.KAIZEN_TAILSCALE };
  process.env.KAIZEN_HOME = mkdtempSync(join(tmpdir(), 'kz-connect-'));
  delete process.env.KAIZEN_PUBLIC_URL;
  process.env.KAIZEN_TAILSCALE = join(tmpdir(), 'no-tailscale-here');
  return () => {
    for (const [k, v] of [['KAIZEN_HOME', old.home], ['KAIZEN_PUBLIC_URL', old.url], ['KAIZEN_TAILSCALE', old.ts]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
}

const ID = 'a1b2c3d4e5f60718';

test('phone QR on the Wi-Fi: private address only, code in the fragment, fits a QR', () => {
  const link = lanPairingLink('192.168.1.20', 4317, 'ABCD2345');
  assert.equal(link, 'http://192.168.1.20:4317/#pair=ABCD2345');
  assert.equal(new URL(link).search, '', 'nothing secret in the query string');
  assert.equal(new URL(link).hash, '#pair=ABCD2345');
  const m = qrEncode(link);
  assert.ok(m.length >= 21 && m.length === m[0]!.length);
  assert.throws(() => lanPairingLink('8.8.8.8', 4317, 'ABCD2345'), /private network/);
  assert.throws(() => lanPairingLink('192.168.1.20', 4317, 'abc&x=1'), /Bad pairing code/);
  for (const ip of ['10.0.0.2', '172.16.5.1', '172.31.0.1', '192.168.0.9', '100.101.1.2', '169.254.3.3']) assert.ok(isPrivateIPv4(ip), ip);
  for (const ip of ['172.32.0.1', '8.8.8.8', '192.169.0.1', '1.2.3', '300.1.1.1']) assert.ok(!isPrivateIPv4(ip), ip);
  const v4 = (address: string, internal = false) => ({ address, family: 'IPv4' as const, internal, netmask: '255.255.255.0', mac: '', cidr: null });
  assert.equal(lanAddress({ lo0: [v4('127.0.0.1', true)], utun: [v4('100.90.1.1')], en0: [v4('192.168.1.7')] }), '192.168.1.7', 'home Wi-Fi first');
  assert.equal(lanAddress({ lo0: [v4('127.0.0.1', true)] }), undefined);
});

test('phone pairing without HTTPS: a Wi-Fi link when serving on the network, none on localhost only; one use, expires', async () => {
  const restore = home();
  try {
    const none = await newPairing(4317, false);
    assert.equal(none.link, null, 'localhost-only server: no plain-HTTP code');
    const p = await newPairing(4317, true);
    if (!lanAddress()) return; // no network on this machine
    assert.equal(p.lan, true);
    assert.match(p.link!, /^http:\/\/[\d.]+:4317\/#pair=[A-Z0-9]{8}$/);
    const code = p.link!.split('#pair=')[1]!;
    const now = Date.now();
    await claimPairing(code, 'phone', now);
    await assert.rejects(claimPairing(code, 'phone', now), /wrong or has expired/, 'single use');
    const late = await newPairing(4317, true);
    await assert.rejects(claimPairing(late.link!.split('#pair=')[1]!, 'phone', late.expires + 1), /expired/, 'expires');
  } finally {
    restore();
  }
});

test('joining: both ends agree on the pairing code and check code without sending either', () => {
  const host = newKeys();
  const joiner = newKeys();
  const a = agree(host.priv, joiner.pub, host.pub, joiner.pub);
  const b = agree(joiner.priv, host.pub, host.pub, joiner.pub);
  assert.deepEqual(a, b);
  assert.match(a.code, /^[0-9A-Z]{5}-[0-9A-Z]{5}$/);
  assert.match(a.check, /^\d{3} \d{3}$/);
  // Someone in the middle swaps in their own key: the check codes no longer match.
  const mitm = newKeys();
  const hostSide = agree(host.priv, mitm.pub, host.pub, mitm.pub);
  const joinSide = agree(joiner.priv, mitm.pub, mitm.pub, joiner.pub);
  assert.notEqual(hostSide.check, joinSide.check);
  assert.throws(() => agree(host.priv, 'short', host.pub, 'short'));
  assert.equal(nodeNameFor("Sam's MacBook-Pro.local"), 'sam-s-macbook-pro');
  assert.equal(nodeNameFor('???'), 'computer');
  assert.deepEqual(parseTo('192.168.1.20'), { name: '192.168.1.20', host: '192.168.1.20', port: 4317 });
  assert.deepEqual(parseTo('studio.local:5000'), { name: 'studio.local', host: 'studio.local', port: 5000 });
  assert.throws(() => parseTo('http://x/y'), /--to/);
});

test('join requests: LAN only, decided once, expire, never show the pairing code', async () => {
  const paired: { name: string; host: string; port: number; code: string }[] = [];
  setPairNode(async (name, b, code) => { paired.push({ name, host: b.host, port: b.port, code }); return { platform: 'linux', harnesses: [] } as never; });
  try {
    const now = Date.now();
    const joiner = newKeys();
    assert.throws(() => requestJoin({ id: ID, port: 4327, pub: joiner.pub }, '8.8.8.8', now), /this network/);
    assert.throws(() => requestJoin({ id: 'nope', port: 4327, pub: joiner.pub }, '192.168.1.9', now), /Bad join/);
    assert.throws(() => requestJoin({ id: ID, port: 4327, pub: 'x' }, '192.168.1.9', now), /Bad join/);

    const r = requestJoin({ name: 'pc<b>', platform: 'linux', id: ID, port: 4327, pub: joiner.pub }, '192.168.1.9', now);
    const mine = agree(joiner.priv, r.pub, r.pub, joiner.pub);
    const waiting = pendingJoins(now);
    assert.equal(waiting.length, 1);
    assert.equal(waiting[0]!.name, 'pcb');
    assert.equal(waiting[0]!.check, mine.check, 'the host shows the same check code');
    assert.ok(!JSON.stringify(waiting).includes(mine.code), 'the pairing code is never listed');

    const d = await decideJoin(r.rid, true, now);
    assert.equal(d.status, 'linked');
    assert.deepEqual(paired, [{ name: 'pcb', host: '192.168.1.9', port: 4327, code: mine.code }]);
    await assert.rejects(decideJoin(r.rid, true, now), /already linked/, 'decided once');
    assert.equal(joinStatus(r.rid, now)!.status, 'linked');

    const late = requestJoin({ id: 'f'.repeat(16), port: 4327, pub: newKeys().pub }, '10.0.0.5', now);
    assert.equal(joinStatus(late.rid, now + JOIN_TTL_MS + 1)!.status, 'expired');
    await assert.rejects(decideJoin(late.rid, true, now + JOIN_TTL_MS + 1), /already expired/);

    const no = requestJoin({ id: 'e'.repeat(16), port: 4327, pub: newKeys().pub }, '10.0.0.6', now);
    assert.equal((await decideJoin(no.rid, false, now)).status, 'denied');
    assert.equal(paired.length, 1);
  } finally {
    setPairNode(undefined);
  }
});

test('join routes: asking needs no token, listing and allowing need the computer\'s own', async () => {
  const restore = home();
  setPairNode(async () => ({ platform: 'linux', harnesses: [] }) as never);
  const server: Server = createServer(createApp(process.cwd(), 'owner-token', () => async (_req, res) => void res.writeHead(404).end()));
  try {
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const joiner = newKeys();
    const ask = await fetch(`${base}/api/connect/join`, { method: 'POST', body: JSON.stringify({ name: 'pc', id: 'c'.repeat(16), port: 4327, pub: joiner.pub }) });
    assert.equal(ask.status, 200);
    const { rid } = (await ask.json()) as { rid: string };
    assert.equal(((await (await fetch(`${base}/api/connect/join/${rid}`)).json()) as { status: string }).status, 'waiting');
    assert.equal((await fetch(`${base}/api/connect/requests`)).status, 401, 'no token, no list');
    const owner = { authorization: 'Bearer owner-token' };
    const list = (await (await fetch(`${base}/api/connect/requests`, { headers: owner })).json()) as { rid: string }[];
    assert.ok(list.some((r) => r.rid === rid));
    const allow = await fetch(`${base}/api/connect/requests/${rid}`, { method: 'POST', headers: owner, body: JSON.stringify({ allow: true }) });
    assert.equal(((await allow.json()) as { status: string }).status, 'linked');
    assert.equal(((await (await fetch(`${base}/api/connect/join/${rid}`)).json()) as { status: string }).status, 'linked');
  } finally {
    setPairNode(undefined);
    server.close();
    restore();
  }
});

test('mDNS: dns-sd browse and lookup, avahi-browse, and escaped names', () => {
  const browse = [
    'Browsing for _ellery._tcp.local',
    'DATE: ---Thu 10 Dec 2026---',
    '16:41:01.762  ...STARTING...',
    'Timestamp     A/R    Flags  if Domain               Service Type         Instance Name',
    '16:41:02.680  Add        3   1 local.               _ellery._tcp.        mac studio',
    '16:41:02.680  Add        2  11 local.               _ellery._tcp.        mac studio',
    '16:41:02.700  Add        2  11 local.               _ellery._tcp.        old-pc',
    '16:41:03.100  Rmv        0  11 local.               _ellery._tcp.        old-pc',
    '16:41:02.680  Add        2  11 local.               _other._tcp.         printer',
  ].join('\n');
  assert.deepEqual(parseDnsSdBrowse(browse), ['mac studio']);

  const lookup = [
    'Lookup mac studio._ellery._tcp.local',
    '16:41:02.680  mac\\032studio._ellery._tcp.local. can be reached at mac-studio.local.:4317 (interface 1) Flags: 1',
    ' id=a1b2c3d4e5f60718 v=1 platform=darwin',
  ].join('\n');
  assert.deepEqual(parseDnsSdLookup(lookup), { host: 'mac-studio.local', port: 4317, txt: { id: ID, v: '1', platform: 'darwin' } });
  assert.equal(parseDnsSdLookup('nothing here'), undefined);

  const avahi = [
    '+;eth0;IPv4;linux\\032box;_ellery._tcp;local',
    '=;eth0;IPv4;linux\\032box;_ellery._tcp;local;linux-box.local;192.168.1.30;4317;"platform=linux" "v=1" "id=a1b2c3d4e5f60718"',
    '=;eth0;IPv6;linux\\032box;_ellery._tcp;local;linux-box.local;fe80::1;4317;"id=a1b2c3d4e5f60718"',
    '=;eth0;IPv4;bad;_ellery._tcp;local;bad.local;192.168.1.31;99999;',
  ].join('\n');
  assert.deepEqual(parseAvahi(avahi), [{ name: 'linux box', host: '192.168.1.30', port: 4317, txt: { platform: 'linux', v: '1', id: ID } }]);
  assert.equal(unescapeName('a\\032b\\.c'), 'a b.c');
});
