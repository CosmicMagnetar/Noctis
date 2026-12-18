import type { IncomingMessage, ServerResponse } from 'node:http';
import { claimPairing, createPairing, formatCode, listDevices, publicDevice, revokeDevice, updateDevice, type Caller, PAIR_TTL_MS } from './devices.js';
import { httpsStatus, pairingLink } from './https.js';
import { loadVapid, notice, sendPush, validSubscription, type Fetch, type Notice, type NoticeKind } from './push.js';
import { qrEncode, qrSvg } from './qr.js';
import { lanAddress, lanPairingLink } from './connect.js';

/**
 * The phone as a remote: pairing, the device list, push subscriptions, and the notifier the rest of
 * the server calls when something needs the person. Hub-wide, not per project.
 */

let servePort = 4317;
let serveHost = '127.0.0.1';
export const setServePort = (p: number, host?: string) => { servePort = p; if (host) serveHost = host; };
/** Listening on the network (`ellery connect`, `serve --host 0.0.0.0`): a phone on the same Wi-Fi can reach it. */
const onLan = () => serveHost === '0.0.0.0' || serveHost === '::';

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
  res.end(JSON.stringify(body));
}

async function body(req: IncomingMessage): Promise<any> {
  let raw = '';
  for await (const c of req) {
    raw += c;
    if (raw.length > 8192) throw new Error('Request too large.');
  }
  return raw ? JSON.parse(raw) : {};
}

/** A pairing code plus, when there is an HTTPS address, the link and its QR code. */
export async function newPairing(port = servePort, lan = onLan()): Promise<{ code: string; display: string; expires: number; url: string | null; link: string | null; qr: boolean[][] | null; lan: boolean; https: Awaited<ReturnType<typeof httpsStatus>> }> {
  const https = await httpsStatus(port);
  // No HTTPS address: on the same Wi-Fi, a plain private address still works with nothing to install
  // (no notifications or offline app there, since phones allow those only over HTTPS).
  const ip = !https.url && lan ? lanAddress() : undefined;
  if (!https.url && !ip) return { code: '', display: '', expires: 0, url: null, link: null, qr: null, lan: false, https };
  const { code, expires } = await createPairing();
  const link = https.url ? pairingLink(https.url, code) : lanPairingLink(ip!, port, code);
  return { code, display: formatCode(code), expires, url: https.url ?? `http://${ip}:${port}`, link, qr: qrEncode(link), lan: !https.url, https };
}

// Claims are not signed in, so they are rate limited per address too.
const tries = new Map<string, { n: number; at: number }>();
function limited(req: IncomingMessage): boolean {
  const ip = String(req.socket.remoteAddress ?? '');
  const t = tries.get(ip);
  const now = Date.now();
  if (!t || now - t.at > PAIR_TTL_MS) { tries.set(ip, { n: 1, at: now }); return false; }
  t.n++;
  return t.n > 10;
}

/** Routes that need no token: only the pairing claim itself. */
export async function phonePublicRoutes(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  if (url.pathname !== '/api/pair/claim') return false;
  if (req.method !== 'POST') return json(res, 405, { error: 'POST only' }), true;
  if (limited(req)) return json(res, 429, { error: 'Too many tries. Make a new code on your computer and wait a few minutes.' }), true;
  const b = await body(req);
  try {
    return json(res, 200, await claimPairing(String(b.code ?? ''), String(b.name ?? 'Phone'))), true;
  } catch (err) {
    return json(res, (err as { status?: number }).status ?? 400, { error: (err as Error).message }), true;
  }
}

/** Signed-in phone routes. Pairing and revoking other devices need the owner's serve token. */
export async function phoneRoutes(req: IncomingMessage, res: ServerResponse, url: URL, who: Caller): Promise<boolean> {
  const owner = who.kind === 'owner';
  const me = who.kind === 'device' ? who.device.id : undefined;
  const p = url.pathname;
  if (p === '/api/pair' && req.method === 'POST') {
    if (!owner) return json(res, 403, { error: 'Pair new phones from your computer.' }), true;
    const pr = await newPairing();
    if (!pr.url) return json(res, 409, { error: pr.https.note ?? 'No HTTPS address yet.', https: pr.https }), true;
    return json(res, 200, { code: pr.code, display: pr.display, expires: pr.expires, url: pr.url, link: pr.link, lan: pr.lan, svg: qrSvg(pr.qr!), https: pr.https }), true;
  }
  if (p === '/api/https' && req.method === 'GET') return json(res, 200, await httpsStatus(servePort, url.searchParams.has('fresh'))), true;
  if (p === '/api/devices' && req.method === 'GET') return json(res, 200, (await listDevices()).map((d) => ({ ...publicDevice(d), you: d.id === me }))), true;
  const dm = p.match(/^\/api\/devices\/(dev-[a-f0-9]{8})$/);
  if (dm && req.method === 'DELETE') {
    if (!owner && dm[1] !== me) return json(res, 403, { error: 'Remove other devices from your computer.' }), true;
    return json(res, 200, { removed: await revokeDevice(dm[1]!) }), true;
  }
  if (p === '/api/push/key' && req.method === 'GET') return json(res, 200, { publicKey: (await loadVapid()).publicKey }), true;
  if (p === '/api/push/subscribe') {
    if (!me) return json(res, 403, { error: 'Pair this phone first.' }), true;
    if (req.method === 'DELETE') { await updateDevice(me, { push: undefined }); return json(res, 200, { ok: true }), true; }
    if (req.method !== 'POST') return json(res, 405, { error: 'POST or DELETE' }), true;
    const sub = (await body(req)).subscription;
    if (!validSubscription(sub)) return json(res, 400, { error: 'That is not a push subscription from a known push service.' }), true;
    await updateDevice(me, { push: { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } } });
    return json(res, 200, { ok: true }), true;
  }
  if (p === '/api/push/test' && req.method === 'POST') {
    if (!me) return json(res, 403, { error: 'Pair this phone first.' }), true;
    const sent = await notifyDevices({ title: 'Ellery', body: 'Notifications work.', url: '/', tag: 'test' }, { only: me, force: true });
    return json(res, 200, { sent }), true;
  }
  return false;
}

// ---------- notifier ----------

const recent = new Map<string, number>();
let fetcher: Fetch | undefined;
/** Tests swap the network out. */
export const setPushFetch = (f: Fetch | undefined) => { fetcher = f; };

/** Push one notice to every paired phone that turned notifications on. Same tag within 20 s: sent once. */
export async function notifyDevices(n: Notice, opts: { only?: string; force?: boolean } = {}): Promise<number> {
  const now = Date.now();
  if (!opts.force && now - (recent.get(n.tag + n.body) ?? 0) < 20_000) return 0;
  recent.set(n.tag + n.body, now);
  const devices = (await listDevices()).filter((d) => d.push && (!opts.only || d.id === opts.only));
  if (!devices.length) return 0;
  const vapid = await loadVapid();
  let sent = 0;
  await Promise.all(devices.map(async (d) => {
    const r = await sendPush(d.push!, n, vapid, fetcher);
    if (r === 'ok') sent++;
    if (r === 'gone') await updateDevice(d.id, { push: undefined });
  }));
  return sent;
}

/** Fire and forget: a failed push never breaks the run that caused it. */
export function notify(kind: NoticeKind, facts: Parameters<typeof notice>[1] = {}): void {
  void notifyDevices(notice(kind, facts)).catch(() => undefined);
}
