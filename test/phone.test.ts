import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createDecipheriv, createECDH, createHmac, createPublicKey, verify } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CSP, createApp } from '../src/daemon/app.js';
import { claimPairing, createPairing, listDevices, normaliseCode } from '../src/daemon/devices.js';
import { httpsStatus, pairingLink } from '../src/daemon/https.js';
import { notifyDevices, setPushFetch } from '../src/daemon/phone.js';
import { encryptPush, loadVapid, notice, scrub, validSubscription, vapidAuth, vapidFile } from '../src/daemon/push.js';
import { qrEncode, qrSvg } from '../src/daemon/qr.js';
import { createHandler } from '../src/daemon/server.js';

const FIXTURE = join(process.cwd(), 'test', 'fixtures', 'rfc8291.json');

function home(): () => void {
  const old = { home: process.env.KAIZEN_HOME, url: process.env.KAIZEN_PUBLIC_URL, ts: process.env.KAIZEN_TAILSCALE };
  process.env.KAIZEN_HOME = mkdtempSync(join(tmpdir(), 'kz-phone-'));
  delete process.env.KAIZEN_PUBLIC_URL;
  process.env.KAIZEN_TAILSCALE = join(process.env.KAIZEN_HOME, 'no-tailscale');
  return () => {
    for (const [k, v] of [['KAIZEN_HOME', old.home], ['KAIZEN_PUBLIC_URL', old.url], ['KAIZEN_TAILSCALE', old.ts]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
}

function repo(): string {
  const r = mkdtempSync(join(tmpdir(), 'kz-phone-repo-'));
  execFileSync('git', ['init', '-q'], { cwd: r });
  writeFileSync(join(r, 'package.json'), JSON.stringify({ name: 'p', scripts: { test: 'node -e 0' } }));
  return r;
}

async function serve(): Promise<{ base: string; server: Server }> {
  const handler = createApp(repo(), 'owner-tok', (r) => createHandler(r, 'owner-tok'));
  const server = createServer((q, s) => void handler(q, s));
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  return { base: `http://127.0.0.1:${(server.address() as { port: number }).port}`, server };
}

/** The receiving side of RFC 8291, to read what the hub sent. */
function decryptPush(body: Buffer, uaPrivate: Buffer, authSecret: Buffer): string {
  const hmac = (k: Buffer, d: Buffer) => createHmac('sha256', k).update(d).digest();
  const salt = body.subarray(0, 16);
  const idlen = body[20]!;
  const asPublic = body.subarray(21, 21 + idlen);
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(uaPrivate);
  const uaPublic = ecdh.getPublicKey();
  const prkKey = hmac(authSecret, ecdh.computeSecret(asPublic));
  const ikm = hmac(prkKey, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12);
  const ct = body.subarray(21 + idlen);
  const d = createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  assert.equal(plain[plain.length - 1], 2, 'last-record delimiter');
  return plain.subarray(0, -1).toString('utf8');
}

function pngSize(buf: Buffer): [number, number] {
  assert.equal(buf.subarray(1, 4).toString(), 'PNG');
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}

test('Web Push encryption reproduces the RFC 8291 example exactly', () => {
  const v = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Record<string, string>;
  const out = encryptPush(Buffer.from(v.plaintext!), { p256dh: v.uaPublic!, auth: v.authSecret! }, { asPrivate: Buffer.from(v.asPrivate!, 'base64url'), salt: Buffer.from(v.salt!, 'base64url') });
  assert.equal(out.toString('base64url'), v.body);
  // And the receiving side reads a fresh message back.
  const msg = encryptPush(Buffer.from('hello'), { p256dh: v.uaPublic!, auth: v.authSecret! });
  assert.equal(decryptPush(msg, Buffer.from(v.uaPrivate!, 'base64url'), Buffer.from(v.authSecret!, 'base64url')), 'hello');
});

test('VAPID keys are made once, kept 0600, and sign a valid ES256 JWT', async () => {
  const restore = home();
  try {
    const v = await loadVapid();
    assert.equal(statSync(vapidFile()).mode & 0o777, 0o600);
    assert.equal((await loadVapid()).publicKey, v.publicKey, 'stable across loads');
    const header = vapidAuth('https://fcm.googleapis.com/fcm/send/abc', v);
    const m = header.match(/^vapid t=([^,]+), k=(.+)$/)!;
    assert.equal(m[2], v.publicKey);
    const [h, c, s] = m[1]!.split('.');
    const claims = JSON.parse(Buffer.from(c!, 'base64url').toString());
    assert.equal(claims.aud, 'https://fcm.googleapis.com');
    assert.ok(claims.exp > Date.now() / 1000 && claims.exp <= Date.now() / 1000 + 24 * 3600);
    const pub = Buffer.from(v.publicKey, 'base64url');
    const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') }, format: 'jwk' });
    assert.ok(verify('sha256', Buffer.from(`${h}.${c}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(s!, 'base64url')));
  } finally {
    restore();
  }
});

test('pairing codes work once, expire, and too many wrong guesses void them', async () => {
  const restore = home();
  try {
    const now = Date.now();
    const a = await createPairing(5 * 60_000, now);
    assert.match(a.code, /^[A-HJ-NP-Z2-9]{8}$/);
    assert.equal(a.expires, now + 5 * 60_000);
    assert.equal(statSync(join(process.env.KAIZEN_HOME!, 'pairing.json')).mode & 0o777, 0o600);
    const dev = await claimPairing(a.code.toLowerCase().replace(/^(....)/, '$1-'), 'My <b>phone</b>', now + 1000);
    assert.match(dev.token, /^[\w-]{40,}$/);
    assert.equal(dev.name, 'My bphoneb', 'markup stripped from names');
    await assert.rejects(claimPairing(a.code, 'again', now + 2000), /wrong or has expired/, 'single use');
    // Only a hash of the device token is stored.
    const stored = readFileSync(join(process.env.KAIZEN_HOME!, 'devices.json'), 'utf8');
    assert.ok(!stored.includes(dev.token));
    assert.equal(statSync(join(process.env.KAIZEN_HOME!, 'devices.json')).mode & 0o777, 0o600);

    const b = await createPairing(5 * 60_000, now);
    await assert.rejects(claimPairing(b.code, 'late', now + 5 * 60_000 + 1), /expired/, 'expired after five minutes');

    const c = await createPairing(5 * 60_000, now);
    for (let i = 0; i < 20; i++) await claimPairing('ZZZZZZZZ', 'guess', now).catch(() => undefined);
    await assert.rejects(claimPairing(c.code, 'after guesses', now), /wrong/, 'brute force voids live codes');
    assert.equal(normaliseCode(' abcd-2345 '), 'ABCD2345');
  } finally {
    restore();
  }
});

test('pairing over HTTP: HTTPS only, device token in the header, revoke ends it', async () => {
  const restore = home();
  const { base, server } = await serve();
  const owner = { authorization: 'Bearer owner-tok', 'content-type': 'application/json' };
  try {
    // No HTTPS address: no pairing code, and the way to get one.
    let r = await fetch(`${base}/api/pair`, { method: 'POST', headers: owner, body: '{}' });
    assert.equal(r.status, 409);
    assert.match(((await r.json()) as { https: { command: string } }).https.command, /^tailscale serve --bg \d+$/);
    process.env.KAIZEN_PUBLIC_URL = 'http://192.168.1.20:4317';
    assert.equal((await fetch(`${base}/api/pair`, { method: 'POST', headers: owner, body: '{}' })).status, 409, 'plain-HTTP LAN address refused');
    assert.throws(() => pairingLink('http://192.168.1.20:4317', 'ABCD2345'), /https/);

    process.env.KAIZEN_PUBLIC_URL = 'https://mac.tail0000.ts.net';
    r = await fetch(`${base}/api/pair`, { method: 'POST', headers: owner, body: '{}' });
    assert.equal(r.status, 200);
    const pair = (await r.json()) as { code: string; url: string; svg: string; display: string };
    assert.equal(pair.url, 'https://mac.tail0000.ts.net');
    assert.match(pair.svg, /^<svg [^>]*viewBox="0 0 \d+ \d+"/);
    assert.doesNotMatch(pair.svg, /style=|<script/i);
    assert.equal(pair.display, `${pair.code.slice(0, 4)}-${pair.code.slice(4)}`);

    // The claim needs no token; it hands back the device token once, in the body.
    r = await fetch(`${base}/api/pair/claim`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: pair.code, name: 'iPhone' }) });
    assert.equal(r.status, 200);
    const dev = (await r.json()) as { id: string; token: string };
    assert.equal((await fetch(`${base}/api/pair/claim`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: pair.code }) })).status, 403);

    const phone = { authorization: `Bearer ${dev.token}`, 'content-type': 'application/json' };
    assert.equal((await fetch(`${base}/api/runs`, { headers: phone })).status, 200, 'a paired phone can use the app');
    const inbox = (await (await fetch(`${base}/api/inbox`, { headers: phone })).json()) as { asks: unknown[]; drafts: unknown[]; proposal: unknown };
    assert.deepEqual([inbox.asks, inbox.drafts, inbox.proposal], [[], [], null]);
    assert.equal((await fetch(`${base}/api/pair`, { method: 'POST', headers: phone, body: '{}' })).status, 403, 'only the computer pairs phones');
    assert.equal((await fetch(`${base}/api/nodes`, { method: 'POST', headers: phone, body: '{}' })).status, 403, 'a phone cannot link machines');
    assert.equal((await fetch(`${base}/api/plan/stop`, { method: 'POST', headers: phone, body: '{}' })).status, 409);
    const list = (await (await fetch(`${base}/api/devices`, { headers: phone })).json()) as Array<Record<string, unknown>>;
    assert.equal(list.length, 1);
    assert.equal(list[0]!.you, true);
    assert.ok(!('hash' in list[0]!) && !JSON.stringify(list).includes(dev.token), 'no hashes or tokens in the list');

    assert.equal((await fetch(`${base}/api/devices/${dev.id}`, { method: 'DELETE', headers: owner })).status, 200);
    assert.equal((await fetch(`${base}/api/runs`, { headers: phone })).status, 401, 'revoked');
    assert.equal((await listDevices()).length, 0);
  } finally {
    server.close();
    restore();
  }
});

test('notifications carry a short line and an app path, never secrets; dead subscriptions are dropped', async () => {
  const restore = home();
  try {
    const leaky = 'Email jane.doe@example.com the API key sk-ant-REDACTEDREDACTEDREDACTED and token=abc123 https://evil.example/x ' + 'x'.repeat(200);
    for (const kind of ['plan-ready', 'agent-ask', 'drafts', 'run-done', 'run-failed', 'out-of-usage'] as const) {
      const n = notice(kind, { title: leaky, count: 3, harness: 'claude' });
      const all = JSON.stringify(n);
      assert.doesNotMatch(all, /jane\.doe|sk-ant|abc123|evil\.example/, kind);
      assert.ok(n.body.length <= 120, `${kind} body is short`);
      assert.match(n.url, /^\/(\?tab=\w+)?$/, 'a path inside the app');
    }
    assert.equal(scrub('Bearer abcdefghijklmnopqrstuvwxyz0123456789'), 'Bearer [secret]');

    // A real round trip: subscribe a device, notify, decrypt what would reach the phone.
    const dev = await claimPairing((await createPairing()).code, 'Pixel');
    const ua = createECDH('prime256v1');
    ua.generateKeys();
    const auth = Buffer.alloc(16, 7);
    const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/xyz', keys: { p256dh: ua.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } };
    assert.ok(validSubscription(sub));
    assert.ok(!validSubscription({ ...sub, endpoint: 'https://169.254.169.254/latest' }), 'only real push services');
    assert.ok(!validSubscription({ ...sub, endpoint: 'http://fcm.googleapis.com/x' }));
    const { updateDevice } = await import('../src/daemon/devices.js');
    await updateDevice(dev.id, { push: sub });

    const sent: Array<{ url: string; headers: Record<string, string>; body: Buffer }> = [];
    setPushFetch(async (url, init) => { sent.push({ url, ...init }); return { status: 201 }; });
    assert.equal(await notifyDevices(notice('agent-ask', { title: leaky })), 1);
    assert.equal(await notifyDevices(notice('agent-ask', { title: leaky })), 0, 'same notice within 20 s is sent once');
    assert.equal(sent[0]!.url, sub.endpoint);
    assert.equal(sent[0]!.headers['content-encoding'], 'aes128gcm');
    assert.match(sent[0]!.headers.authorization!, /^vapid t=/);
    assert.ok(!sent[0]!.body.toString('latin1').includes('needs you'), 'the push service sees only ciphertext');
    const payload = JSON.parse(decryptPush(sent[0]!.body, ua.getPrivateKey(), auth)) as Record<string, string>;
    assert.equal(payload.title, 'An agent needs you');
    assert.doesNotMatch(JSON.stringify(payload), new RegExp(`${dev.token}|jane|sk-ant`));

    setPushFetch(async () => ({ status: 410 }));
    await notifyDevices(notice('drafts', { count: 2 }));
    assert.equal((await listDevices())[0]!.push, undefined, '410 Gone removes the subscription');
  } finally {
    setPushFetch(undefined);
    restore();
  }
});

test('Tailscale: detected, and the exact serve command until it is serving', async () => {
  const restore = home();
  try {
    const fake = join(process.env.KAIZEN_HOME!, 'tailscale');
    const write = (serving: boolean) => {
      writeFileSync(fake, `#!/bin/sh\nif [ "$1" = "status" ]; then echo '{"BackendState":"Running","Self":{"DNSName":"mac.tail0000.ts.net."}}'; else ${serving ? `echo '{"Web":{"mac.tail0000.ts.net:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:4999"}}}}}'` : "echo '{}'"}; fi\n`);
      chmodSync(fake, 0o755);
    };
    process.env.KAIZEN_TAILSCALE = fake;
    write(false);
    let s = await httpsStatus(4999, true);
    assert.equal(s.url, null);
    assert.equal(s.command, 'tailscale serve --bg 4999');
    assert.equal(s.tailscale.dnsName, 'mac.tail0000.ts.net');
    write(true);
    s = await httpsStatus(4999, true);
    assert.equal(s.url, 'https://mac.tail0000.ts.net');
    assert.equal(s.source, 'tailscale');
    assert.equal(pairingLink(s.url!, 'ABCD2345'), 'https://mac.tail0000.ts.net/#pair=ABCD2345', 'the code rides in the fragment, never sent to a server');
  } finally {
    restore();
  }
});

test('QR encoder: right size, finder patterns, an SVG without styles', () => {
  const m = qrEncode('https://mac.tail0000.ts.net/#pair=ABCD2345');
  assert.equal(m.length, 29, 'version 3 for a pairing link at level M');
  const finder = (x0: number, y0: number) => {
    for (let y = 0; y < 7; y++) for (let x = 0; x < 7; x++) {
      const d = Math.max(Math.abs(x - 3), Math.abs(y - 3));
      assert.equal(m[y0 + y]![x0 + x], d !== 2, `finder at ${x0},${y0}`);
    }
  };
  finder(0, 0); finder(m.length - 7, 0); finder(0, m.length - 7);
  assert.equal(m[m.length - 8]![8], true, 'dark module');
  assert.equal(qrEncode('x'.repeat(213)).length, 57, 'version 10 holds 213 bytes');
  assert.throws(() => qrEncode('x'.repeat(214)));
  assert.doesNotMatch(qrSvg(m), /style/);
});

test('installable app: manifest, icons, service worker shape, and the CSP still holds', async () => {
  const restore = home();
  const { base, server } = await serve();
  try {
    const page = await fetch(`${base}/`);
    assert.equal(page.headers.get('content-security-policy'), CSP);
    const html = await page.text();
    for (const tag of ['rel="manifest" href="/manifest.webmanifest"', 'rel="apple-touch-icon" href="/icons/icon-180.png"', 'name="apple-mobile-web-app-capable" content="yes"', 'src="/phone.js"', 'id="tab-inbox"', 'id="inbox"', 'id="pair-form"']) assert.ok(html.includes(tag), tag);
    assert.ok(html.indexOf('src="/phone.js"') < html.indexOf('src="/app.js"'), 'phone.js first, so pairing runs before sign-in');

    const mr = await fetch(`${base}/manifest.webmanifest`);
    assert.match(mr.headers.get('content-type') ?? '', /application\/manifest\+json/);
    const man = (await mr.json()) as { name: string; start_url: string; scope: string; display: string; icons: Array<{ src: string; sizes: string; purpose: string }> };
    assert.equal(man.display, 'standalone');
    assert.equal(man.scope, '/');
    assert.ok(man.start_url.startsWith('/'));
    assert.ok(man.icons.some((i) => i.sizes === '192x192') && man.icons.some((i) => i.sizes === '512x512' && i.purpose === 'maskable'));
    for (const src of [...man.icons.map((i) => i.src), '/icons/icon-180.png']) {
      const r = await fetch(base + src);
      assert.equal(r.headers.get('content-type'), 'image/png', src);
      const [w, h] = pngSize(Buffer.from(await r.arrayBuffer()));
      assert.equal(w, h);
      assert.ok(src.includes(String(w)), `${src} is ${w}px`);
    }

    const swr = await fetch(`${base}/sw.js`);
    assert.match(swr.headers.get('content-type') ?? '', /javascript/);
    assert.equal(swr.headers.get('content-security-policy'), CSP);
    const sw = await swr.text();
    assert.doesNotThrow(() => new Function(sw));
    for (const ev of ['install', 'activate', 'fetch', 'push', 'notificationclick']) assert.match(sw, new RegExp(`addEventListener\\('${ev}'`), ev);
    const shell = JSON.parse(sw.match(/const SHELL = (\[[^\]]*\])/)![1]!.replace(/'/g, '"')) as string[];
    assert.ok(shell.includes('/') && shell.includes('/app.js') && shell.includes('/phone.js'));
    assert.ok(!shell.some((p) => p.startsWith('/api')), 'no API response is ever cached');
    assert.match(sw, /url\.pathname\.startsWith\('\/api\/'\)\) return;/);

    const js = await (await fetch(`${base}/phone.js`)).text();
    assert.doesNotThrow(() => new Function(js));
    assert.doesNotMatch(js, /style="|\.style\./, 'no inline styles from the phone script');
    assert.doesNotMatch(js, /[?&]token=|#token=/, 'tokens never go into a URL');
    assert.equal((await fetch(`${base}/api/inbox`)).status, 401);
  } finally {
    server.close();
    restore();
  }
});
