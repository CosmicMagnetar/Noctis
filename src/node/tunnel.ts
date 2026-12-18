import { randomBytes, randomInt, scryptSync } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer as createHttp, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createHttps, request as httpsRequest, type RequestOptions, type Server as TlsServer } from 'node:https';
import { hostname } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo, Socket } from 'node:net';
import type { TLSSocket } from 'node:tls';
import { kaizenHome } from '../core/ledger.js';
import { advertise, type Beacon, findDevice } from './discover.js';

/**
 * Cable-free links between a person's own machines on one network, with no VPN, certificate or
 * account. The machine that shares itself shows a one-time code; the other types it. The code (50
 * bits, five minutes, five tries) is stretched with scrypt into the key of one TLS handshake, which
 * hands over a random 256-bit key. Every later connection is TLS keyed by that (ECDHE-PSK: both ends
 * prove they hold it, and past traffic stays private even if it leaks). Nothing listens for plain
 * HTTP on the network, and the serve token never leaves the machine.
 */
const TLS = { minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2', ciphers: 'ECDHE-PSK-CHACHA20-POLY1305' } as const;
export const PAIR_MS = 5 * 60_000;
export const PAIR_TRIES = 5;
export const SHARE_PORT = 4327;
export const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford base32: no I, L, O or U to misread

export interface Hub {
  id: string;
  name: string;
  key: string;
  at: number;
}
interface ShareFile {
  id: string;
  hubs: Hub[];
}
/** The hub's side of one link, stored with the node in ~/.kaizen/nodes.json (0600). */
export interface Tunnel {
  device: string;
  hub: string;
  key: string;
  host: string;
  port: number;
}

const shareFile = () => join(kaizenHome(), 'share.json');

export async function loadShare(): Promise<ShareFile> {
  if (existsSync(shareFile())) {
    try {
      const s = JSON.parse(await readFile(shareFile(), 'utf8')) as ShareFile;
      if (s.id && Array.isArray(s.hubs)) return s;
    } catch { /* rewritten below */ }
  }
  const s = { id: randomBytes(8).toString('hex'), hubs: [] };
  await saveShare(s);
  return s;
}

async function saveShare(s: ShareFile): Promise<void> {
  await mkdir(kaizenHome(), { recursive: true });
  await writeFile(shareFile(), JSON.stringify(s, null, 2), { mode: 0o600 });
  await chmod(shareFile(), 0o600);
}

export async function revokeHub(id: string): Promise<boolean> {
  const s = await loadShare();
  const left = s.hubs.filter((h) => h.id !== id);
  if (left.length === s.hubs.length) return false;
  await saveShare({ ...s, hubs: left });
  return true;
}

export function newCode(): string {
  const c = Array.from({ length: 10 }, () => ALPHABET[randomInt(32)]).join('');
  return `${c.slice(0, 5)}-${c.slice(5)}`;
}
export function normalCode(code: string): string {
  return code.toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1').replace(/[^0-9A-Z]/g, '');
}
export function codeKey(code: string, device: string): Buffer {
  return scryptSync(normalCode(code), `kaizen-pair:${device}`, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
}

const reply = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};

async function smallJson(req: IncomingMessage): Promise<any> {
  let raw = '';
  for await (const c of req) {
    raw += c;
    if (raw.length > 4096) throw new Error('Too large.');
  }
  return raw ? JSON.parse(raw) : {};
}

// ---------- the machine that shares itself ----------

export interface Share {
  port: number;
  id: string;
  /** A fresh one-time code (or the one given, e.g. agreed by `ellery connect`); replaces any earlier one. */
  pair(given?: string): { code: string; expires: number };
  pairing(): { expires: number } | undefined;
  close(): Promise<void>;
}

/** `handle` is nodeRoutes(): it only ever sees /api/node/ requests from a paired hub. */
export async function startShare(handle: (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean>, opts: { port?: number; host?: string; beacon?: boolean; onPaired?: (h: Hub) => void } = {}): Promise<Share> {
  const { id } = await loadShare();
  // Handshakes are synchronous, so paired keys are kept in memory and re-read per request for revocation.
  const keys = new Map((await loadShare()).hubs.map((h) => [h.id, Buffer.from(h.key, 'base64')]));
  let open: { key: Buffer; expires: number; tries: number } | undefined;
  const who = new WeakMap<object, string>();

  const server: TlsServer = createHttps({
    ...TLS,
    pskCallback: (socket: TLSSocket, identity: string) => {
      who.set(socket, identity);
      if (identity === `pair:${id}`) {
        if (!open || Date.now() > open.expires || open.tries >= PAIR_TRIES) return null;
        open.tries++;
        return open.key;
      }
      return identity.startsWith('hub:') ? keys.get(identity.slice(4)) ?? null : null;
    },
  } as Parameters<typeof createHttps>[0], (req, res) => {
    void (async () => {
      const identity = who.get(req.socket) ?? '';
      const url = new URL(req.url ?? '/', 'http://share');
      if (identity === `pair:${id}`) {
        if (req.method !== 'POST' || url.pathname !== '/pair') return reply(res, 404, { error: 'not found' });
        if (!open || Date.now() > open.expires) return reply(res, 410, { error: 'That code has expired.' });
        open = undefined; // one use
        const b = await smallJson(req);
        const hub: Hub = { id: randomBytes(8).toString('hex'), name: String(b.name ?? 'hub').replace(/[^\w .-]/g, '').slice(0, 40), key: randomBytes(32).toString('base64'), at: Date.now() };
        const s = await loadShare();
        await saveShare({ ...s, hubs: [...s.hubs, hub] });
        keys.set(hub.id, Buffer.from(hub.key, 'base64'));
        opts.onPaired?.(hub);
        return reply(res, 200, { hub: hub.id, key: hub.key, name: hostname() });
      }
      const hubId = identity.slice(4);
      if (!(await loadShare()).hubs.some((h) => h.id === hubId)) {
        keys.delete(hubId);
        return reply(res, 401, { error: 'This link was removed.' });
      }
      if (!url.pathname.startsWith('/api/node/') || !(await handle(req, res, url))) reply(res, 404, { error: 'not found' });
    })().catch((err: Error) => { if (!res.headersSent) reply(res, 400, { error: err.message }); else res.end(); });
  });
  server.on('tlsClientError', () => undefined); // a wrong key is simply refused
  server.requestTimeout = 0; // parts stream for as long as they run
  const sockets = new Set<Socket>();
  server.on('connection', (s: Socket) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  const host = opts.host ?? '0.0.0.0';
  await new Promise<void>((ok, fail) => server.once('error', fail).listen(opts.port ?? SHARE_PORT, host, ok));
  const port = (server.address() as AddressInfo).port;
  const pairing = () => (open && Date.now() < open.expires && open.tries < PAIR_TRIES ? { expires: open.expires } : undefined);
  const stop = opts.beacon === false ? () => undefined : advertise(() => ({ id, name: hostname().split('.')[0]!, platform: process.platform, port, pairing: Boolean(pairing()) }));
  return {
    port, id, pairing,
    pair(given?: string) {
      const code = given ?? newCode();
      open = { key: codeKey(code, id), expires: Date.now() + PAIR_MS, tries: 0 };
      return { code, expires: open.expires };
    },
    close: () => {
      stop();
      for (const s of sockets) s.destroy();
      return new Promise((ok) => server.close(() => ok()));
    },
  };
}

// ---------- the hub ----------

const psk = (identity: string, key: Buffer) => ({ ...TLS, agent: false as const, pskCallback: () => ({ psk: key, identity }), checkServerIdentity: () => undefined });

/** Trade the code shown on the other machine for this link's own key. */
export function pairWith(b: Pick<Beacon, 'id' | 'host' | 'port'>, code: string): Promise<Tunnel> {
  const body = JSON.stringify({ name: hostname().split('.')[0] });
  return new Promise((ok, fail) => {
    const req = httpsRequest({ host: b.host, port: b.port, method: 'POST', path: '/pair', timeout: 10_000, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }, ...psk(`pair:${b.id}`, codeKey(code, b.id)) } as unknown as RequestOptions, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        try {
          const j = JSON.parse(raw) as { hub?: string; key?: string; error?: string };
          if (res.statusCode !== 200 || !j.hub || !j.key) throw new Error(j.error ?? 'Pairing was refused.');
          ok({ device: b.id, hub: j.hub, key: j.key, host: b.host, port: b.port });
        } catch (err) { fail(err as Error); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('That machine did not answer.')));
    req.on('error', (err: NodeJS.ErrnoException) => fail(['EPROTO', 'ECONNRESET'].includes(err.code ?? '') ? new Error('Wrong or expired code. Make a new one on the other machine and try again.') : err));
    req.end(body);
  });
}

interface Forward {
  url: string;
  token: string;
  tunnel: Tunnel;
}
const forwards = new Map<string, Promise<Forward>>();

/**
 * A loopback door to one paired machine, so the rest of Ellery talks to it like any other node.
 * The door has its own random token: other programs on this computer cannot use it.
 */
export function forwardTo(t: Tunnel, moved?: (t: Tunnel) => Promise<void>): Promise<Forward> {
  const k = `${t.device}:${t.hub}`;
  let f = forwards.get(k);
  if (!f) forwards.set(k, (f = openForward(t, moved)));
  return f;
}

async function openForward(start: Tunnel, moved?: (t: Tunnel) => Promise<void>): Promise<Forward> {
  const t = { ...start };
  const token = randomBytes(24).toString('base64url');
  const key = Buffer.from(t.key, 'base64');
  let looking: Promise<void> | undefined;
  const server: Server = createHttp((req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) return reply(res, 401, { error: 'unauthorised' });
    const headers = { ...req.headers };
    delete headers.authorization;
    delete headers.host;
    delete headers.connection;
    const out = httpsRequest({ host: t.host, port: t.port, method: req.method, path: req.url, headers, ...psk(`hub:${t.hub}`, key) } as unknown as RequestOptions, (r) => {
      const h = { ...r.headers };
      delete h.connection;
      res.writeHead(r.statusCode ?? 502, h);
      r.on('error', () => res.destroy());
      r.pipe(res);
    });
    out.on('socket', (s) => { s.setTimeout(8000, () => { if (s.connecting) out.destroy(new Error('connect timeout')); }); });
    out.on('error', (err) => {
      // It may have a new address (Wi-Fi changed): look for the same device, for the next call.
      looking ??= findDevice(t.device).then(async (b) => {
        if (b && (b.host !== t.host || b.port !== t.port)) {
          t.host = b.host;
          t.port = b.port;
          await moved?.(t);
        }
      }).catch(() => undefined).finally(() => { looking = undefined; });
      if (!res.headersSent) reply(res, 502, { error: `That machine did not answer (${err.message}).` });
      else res.destroy();
    });
    res.on('close', () => { if (!res.writableFinished) out.destroy(); });
    req.pipe(out);
  });
  server.requestTimeout = 0;
  await new Promise<void>((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
  server.unref(); // never keeps a command alive on its own
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token, tunnel: t };
}
