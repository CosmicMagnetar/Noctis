import { createHash, createPublicKey, diffieHellman, generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { hostname, networkInterfaces } from 'node:os';
import { pairNode } from '../node/client.js';
import { NODE_NAME } from '../node/protocol.js';
import { ALPHABET } from '../node/tunnel.js';
import type { Caller } from './devices.js';

/**
 * `ellery connect`: phones and other computers on the same Wi-Fi, with nothing to install.
 *
 * Phones: when there is no HTTPS address, the pairing QR points at this machine's private LAN
 * address. The one-time code still rides in the URL fragment, which browsers never send.
 *
 * Computers: the joining machine sends its public key (X25519) and where its share listens; the host
 * answers with its own. Both derive the same pairing code without it ever crossing the network, and
 * the same six-digit check code, which the person compares on both screens before allowing the join
 * on the host. A fake host or one in the middle gets different keys, so the check codes differ.
 */

export const JOIN_TTL_MS = 2 * 60_000;
const MAX_PENDING = 5;

// ---------- phone: the LAN address ----------

/** RFC 1918, CGNAT (Tailscale's 100.64/10) and link-local IPv4: never reachable from the internet. */
export function isPrivateIPv4(ip: string): boolean {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = p as [number, number];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254);
}

/** This machine's address on the Wi-Fi or Ethernet, preferring home-network ranges. */
export function lanAddress(ifaces = networkInterfaces()): string | undefined {
  const all = Object.values(ifaces).flat().filter((i) => i && i.family === 'IPv4' && !i.internal && isPrivateIPv4(i.address)).map((i) => i!.address);
  return all.find((a) => a.startsWith('192.168.')) ?? all.find((a) => a.startsWith('10.')) ?? all.find((a) => !a.startsWith('100.') && !a.startsWith('169.254.')) ?? all[0];
}

/** The link in the phone QR on a plain LAN address. Refuses anything but a private address. */
export function lanPairingLink(ip: string, port: number, code: string): string {
  if (!isPrivateIPv4(ip)) throw new Error('A plain http:// pairing link is only for a private network address (192.168.x, 10.x, 172.16–31.x).');
  if (!/^[A-Z0-9]{4,16}$/.test(code)) throw new Error('Bad pairing code.');
  return `http://${ip}:${port}/#pair=${code}`;
}

// ---------- computers: key agreement ----------

const SPKI_X25519 = Buffer.from('302a300506032b656e032100', 'hex');

export function newKeys(): { pub: string; priv: KeyObject } {
  const { publicKey, privateKey } = generateKeyPairSync('x25519');
  return { pub: publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url'), priv: privateKey };
}

function importPub(pub: string): KeyObject {
  const raw = Buffer.from(String(pub), 'base64url');
  if (raw.length !== 32) throw new Error('Bad key.');
  return createPublicKey({ key: Buffer.concat([SPKI_X25519, raw]), format: 'der', type: 'spki' });
}

/** Both ends call this with the same two public keys (host first) and get the same answer. */
export function agree(priv: KeyObject, theirPub: string, hostPub: string, joinPub: string): { code: string; check: string } {
  const shared = diffieHellman({ privateKey: priv, publicKey: importPub(theirPub) });
  const h = (label: string) => createHash('sha256').update(`ellery-connect-v1|${label}|${hostPub}|${joinPub}|`).update(shared).digest();
  const c = h('code');
  const code = Array.from(c.subarray(0, 10), (b) => ALPHABET[b & 31]).join('');
  const n = h('check').readUInt32BE(0) % 1_000_000;
  const check = String(n).padStart(6, '0');
  return { code: `${code.slice(0, 5)}-${code.slice(5)}`, check: `${check.slice(0, 3)} ${check.slice(3)}` };
}

/** A node name from a machine's host name: "Sam's MacBook-Pro.local" → "sam-s-macbook-pro". */
export function nodeNameFor(name: string): string {
  const n = name.toLowerCase().split('.')[0]!.replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 31);
  return NODE_NAME.test(n) ? n : 'computer';
}

// ---------- computers: join requests (the host's side) ----------

export type JoinStatus = 'waiting' | 'linked' | 'denied' | 'expired' | 'failed';

interface JoinRequest {
  rid: string;
  name: string;
  platform: string;
  ip: string;
  id: string;
  port: number;
  code: string;
  check: string;
  at: number;
  status: JoinStatus;
  error?: string;
}

const requests = new Map<string, JoinRequest>();
/** Tests swap these: who to pair with, and the clock. */
let pair: typeof pairNode = pairNode;
export const setPairNode = (f: typeof pairNode | undefined) => { pair = f ?? pairNode; };

function sweep(now: number): void {
  for (const r of requests.values()) {
    if (r.status === 'waiting' && now - r.at > JOIN_TTL_MS) r.status = 'expired';
    if (now - r.at > 10 * JOIN_TTL_MS) requests.delete(r.rid);
  }
}

/** A machine asks to join. Returns the host's key; the code and check code stay on each side. */
export function requestJoin(b: { name?: unknown; platform?: unknown; id?: unknown; port?: unknown; pub?: unknown }, ip: string, now = Date.now()): { rid: string; pub: string; host: string } {
  sweep(now);
  const id = String(b.id ?? '');
  const port = Number(b.port);
  if (!/^[0-9a-f]{16}$/.test(id) || !Number.isInteger(port) || port < 1 || port > 65535) throw Object.assign(new Error('Bad join request.'), { status: 400 });
  if (!isPrivateIPv4(ip) && ip !== '127.0.0.1') throw Object.assign(new Error('Joining works only from this network.'), { status: 403 });
  if ([...requests.values()].filter((r) => r.status === 'waiting').length >= MAX_PENDING) throw Object.assign(new Error('Too many machines are waiting. Try again in a minute.'), { status: 429 });
  const keys = newKeys();
  const joinPub = String(b.pub ?? '');
  let agreed: { code: string; check: string };
  try {
    agreed = agree(keys.priv, joinPub, keys.pub, joinPub);
  } catch {
    throw Object.assign(new Error('Bad join request.'), { status: 400 });
  }
  const rid = randomBytes(16).toString('hex');
  // The same machine asking again replaces its older request.
  for (const r of requests.values()) if (r.id === id && r.status === 'waiting') requests.delete(r.rid);
  requests.set(rid, {
    rid, id, port, ip, at: now, status: 'waiting', ...agreed,
    name: String(b.name ?? '').replace(/[^\w .'-]/g, '').slice(0, 40) || 'computer',
    platform: String(b.platform ?? '').replace(/[^a-z0-9]/gi, '').slice(0, 12),
  });
  return { rid, pub: keys.pub, host: hostname().split('.')[0]! };
}

export function joinStatus(rid: string, now = Date.now()): { status: JoinStatus; node?: string; error?: string } | undefined {
  sweep(now);
  const r = requests.get(rid);
  return r && { status: r.status, ...(r.status === 'linked' ? { node: nodeNameFor(r.name) } : {}), ...(r.error ? { error: r.error } : {}) };
}

/** What the host's person sees: never the pairing code itself. */
export function pendingJoins(now = Date.now()): { rid: string; name: string; platform: string; ip: string; check: string; expires: number }[] {
  sweep(now);
  return [...requests.values()].filter((r) => r.status === 'waiting').map((r) => ({ rid: r.rid, name: r.name, platform: r.platform, ip: r.ip, check: r.check, expires: r.at + JOIN_TTL_MS }));
}

/** The one confirm. Each request is decided once; allowing it pairs the machine as a linked node. */
export async function decideJoin(rid: string, allow: boolean, now = Date.now()): Promise<{ status: JoinStatus; node?: string; error?: string }> {
  sweep(now);
  const r = requests.get(rid);
  if (!r) throw Object.assign(new Error('No such request.'), { status: 404 });
  if (r.status !== 'waiting') throw Object.assign(new Error(`That request is already ${r.status}.`), { status: 409 });
  if (!allow) {
    r.status = 'denied';
    return { status: r.status };
  }
  r.status = 'linked'; // claimed before the await, so a second "allow" cannot pair twice
  const node = nodeNameFor(r.name);
  try {
    await pair(node, { id: r.id, host: r.ip, port: r.port }, r.code);
    return { status: r.status, node };
  } catch (err) {
    r.status = 'failed';
    r.error = (err as Error).message;
    return { status: r.status, error: r.error };
  }
}

// ---------- routes ----------

function json(res: ServerResponse, status: number, body: unknown): true {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
  res.end(JSON.stringify(body));
  return true;
}

async function small(req: IncomingMessage): Promise<any> {
  let raw = '';
  for await (const c of req) {
    raw += c;
    if (raw.length > 2048) throw Object.assign(new Error('Request too large.'), { status: 413 });
  }
  return raw ? JSON.parse(raw) : {};
}

const tries = new Map<string, { n: number; at: number }>();
const ipOf = (req: IncomingMessage) => String(req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');

/** No token: asking to join, and polling that request (its id is 128 random bits). */
export async function connectPublicRoutes(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  if (url.pathname === '/api/connect/join' && req.method === 'POST') {
    const ip = ipOf(req);
    const t = tries.get(ip);
    const now = Date.now();
    if (!t || now - t.at > JOIN_TTL_MS) tries.set(ip, { n: 1, at: now });
    else if (++t.n > 10) return json(res, 429, { error: 'Too many tries. Wait a few minutes.' });
    try {
      return json(res, 200, requestJoin(await small(req), ip));
    } catch (err) {
      return json(res, (err as { status?: number }).status ?? 400, { error: (err as Error).message });
    }
  }
  const m = url.pathname.match(/^\/api\/connect\/join\/([0-9a-f]{32})$/);
  if (m && req.method === 'GET') {
    const s = joinStatus(m[1]!);
    return s ? json(res, 200, s) : json(res, 404, { error: 'No such request.' });
  }
  return false;
}

/** The host's own token only: list waiting machines and allow or deny one. */
export async function connectRoutes(req: IncomingMessage, res: ServerResponse, url: URL, who: Caller): Promise<boolean> {
  if (!url.pathname.startsWith('/api/connect/')) return false;
  if (who.kind !== 'owner') return json(res, 403, { error: 'Do this on your computer.' });
  if (url.pathname === '/api/connect/requests' && req.method === 'GET') return json(res, 200, pendingJoins());
  const m = url.pathname.match(/^\/api\/connect\/requests\/([0-9a-f]{32})$/);
  if (m && req.method === 'POST') {
    try {
      return json(res, 200, await decideJoin(m[1]!, (await small(req)).allow === true));
    } catch (err) {
      return json(res, (err as { status?: number }).status ?? 400, { error: (err as Error).message });
    }
  }
  return json(res, 404, { error: 'not found' });
}
