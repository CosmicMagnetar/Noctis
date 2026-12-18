import { createCipheriv, createECDH, createHmac, createPrivateKey, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { kaizenHome } from '../core/ledger.js';

/**
 * Web Push from the hub, with nothing but node:crypto:
 * - VAPID (RFC 8292): an ES256 JWT signed with a P-256 key kept in ~/.kaizen/vapid.json (0600).
 * - Message encryption (RFC 8291, aes128gcm from RFC 8188), so the push service sees only ciphertext.
 * Payloads are a title, a short line and a path inside the app. Never a secret, never a full email.
 */

export interface PushSubscriptionJSON {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface Vapid {
  /** Uncompressed P-256 public key, base64url: the browser's applicationServerKey. */
  publicKey: string;
  privateKey: KeyObject;
  subject: string;
}

const b64u = (b: Buffer | Uint8Array) => Buffer.from(b).toString('base64url');
const hmac = (key: Buffer, data: Buffer) => createHmac('sha256', key).update(data).digest();

export const vapidFile = () => join(kaizenHome(), 'vapid.json');

/** Load the hub's VAPID key pair, making it on first use. The file is readable only by its owner. */
export async function loadVapid(subject = 'mailto:kaizen@localhost'): Promise<Vapid> {
  const file = vapidFile();
  let jwk: Record<string, string>;
  if (existsSync(file)) {
    jwk = JSON.parse(await readFile(file, 'utf8')) as Record<string, string>;
  } else {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    jwk = privateKey.export({ format: 'jwk' }) as Record<string, string>;
    await mkdir(kaizenHome(), { recursive: true, mode: 0o700 });
    await writeFile(file, JSON.stringify(jwk) + '\n', { mode: 0o600 });
  }
  await chmod(file, 0o600).catch(() => undefined);
  const privateKey = createPrivateKey({ key: jwk, format: 'jwk' });
  const publicKey = b64u(Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]));
  return { publicKey, privateKey, subject };
}

/** The Authorization header for one push service origin (RFC 8292). Valid for 12 hours. */
export function vapidAuth(endpoint: string, v: Vapid, now = Date.now()): string {
  const aud = new URL(endpoint).origin;
  const enc = (o: unknown) => b64u(Buffer.from(JSON.stringify(o)));
  const unsigned = `${enc({ typ: 'JWT', alg: 'ES256' })}.${enc({ aud, exp: Math.floor(now / 1000) + 12 * 3600, sub: v.subject })}`;
  const sig = sign('sha256', Buffer.from(unsigned), { key: v.privateKey, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${unsigned}.${b64u(sig)}, k=${v.publicKey}`;
}

/**
 * Encrypt one push message (RFC 8291 §3, RFC 8188 single record). `asPrivate` and `salt` are only
 * passed in by the RFC test vector; normally both are fresh per message.
 */
export function encryptPush(plaintext: Buffer, sub: PushSubscriptionJSON['keys'], opts: { asPrivate?: Buffer; salt?: Buffer } = {}): Buffer {
  const uaPublic = Buffer.from(sub.p256dh, 'base64url');
  const authSecret = Buffer.from(sub.auth, 'base64url');
  if (uaPublic.length !== 65 || uaPublic[0] !== 4) throw new Error('Bad subscription key.');
  if (authSecret.length !== 16) throw new Error('Bad subscription auth secret.');
  const ecdh = createECDH('prime256v1');
  if (opts.asPrivate) ecdh.setPrivateKey(opts.asPrivate);
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const ecdhSecret = ecdh.computeSecret(uaPublic);
  const salt = opts.salt ?? randomBytes(16);
  // HKDF with SHA-256, written out: every output here is at most one hash long.
  const prkKey = hmac(authSecret, ecdhSecret);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = hmac(prkKey, Buffer.concat([keyInfo, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12);
  const rs = 4096;
  if (plaintext.length + 1 + 16 + 86 > rs) throw new Error('Push message too long.');
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(rs, 16);
  header[20] = asPublic.length;
  return Buffer.concat([header, asPublic, body]);
}

// ---------- what a notification may say ----------

export type NoticeKind = 'plan-ready' | 'agent-ask' | 'drafts' | 'run-done' | 'run-failed' | 'out-of-usage';

export interface Notice {
  title: string;
  body: string;
  /** A path inside the app, never a full URL and never a token. */
  url: string;
  tag: string;
}

/** Strip anything that looks like a secret or an address, then cut to a short line. */
export function scrub(text: string, max = 80): string {
  const clean = String(text ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\b[\w.+-]+@[\w-]+(\.[\w-]+)+\b/g, '[email]')
    .replace(/\bhttps?:\/\/\S+/gi, '[link]')
    .replace(/\b(sk|pk|rk|ghp|gho|ghs|xox[abposr]|AKIA|AIza)[-_A-Za-z0-9]{8,}/g, '[secret]')
    .replace(/\b(bearer|token|password|passwd|secret|api[-_ ]?key)\b\s*[:=]?\s*\S+/gi, '$1 [secret]')
    .replace(/[A-Za-z0-9+/_=-]{24,}/g, '[secret]')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return clean.length > max ? clean.slice(0, max - 1).trimEnd() + '…' : clean;
}

const AGENT: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode', hermes: 'Hermes', custom: 'A custom agent' };

/**
 * Build the notification for one event from fixed wording. Callers pass only the facts below; free
 * text (a part's title) goes through `scrub`. Agent questions and drafts never include their text.
 */
export function notice(kind: NoticeKind, facts: { title?: string; count?: number; harness?: string; status?: string } = {}): Notice {
  const t = facts.title ? scrub(facts.title, 60) : '';
  const n = Math.max(0, Math.floor(facts.count ?? 0));
  switch (kind) {
    case 'plan-ready':
      return { title: 'Plan ready', body: `${n ? `${n} part${n === 1 ? '' : 's'}` : 'A plan'} waiting for Start${t ? `: ${t}` : ''}`, url: '/?tab=inbox', tag: 'plan' };
    case 'agent-ask':
      return { title: 'An agent needs you', body: t ? `Question about: ${t}` : 'Open Ellery to answer.', url: '/?tab=inbox', tag: 'ask' };
    case 'drafts':
      return { title: 'Drafts need you', body: `${n || 'Some'} action${n === 1 ? '' : 's'} wait for approval. Nothing was sent.`, url: '/?tab=inbox', tag: 'drafts' };
    case 'run-done':
      return { title: 'Finished', body: t || 'A run finished.', url: '/?tab=plan', tag: 'run' };
    case 'run-failed':
      return { title: 'Failed', body: t || 'A run failed.', url: '/?tab=plan', tag: 'run' };
    case 'out-of-usage':
      return { title: 'Out of usage', body: `${AGENT[facts.harness ?? ''] ?? 'An agent'} ran out of usage.`, url: '/?tab=inbox', tag: 'fuel' };
  }
}

// ---------- sending ----------

/** Push services browsers use. A subscription pointing anywhere else is refused (no SSRF). */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^web\.push\.apple\.com$/, /\.push\.apple\.com$/, /\.notify\.windows\.com$/, /^android\.googleapis\.com$/];

export function validSubscription(s: unknown): s is PushSubscriptionJSON {
  const x = s as PushSubscriptionJSON;
  if (!x || typeof x.endpoint !== 'string' || !x.keys || typeof x.keys.p256dh !== 'string' || typeof x.keys.auth !== 'string') return false;
  try {
    const u = new URL(x.endpoint);
    if (u.protocol !== 'https:' || u.username || u.password || x.endpoint.length > 1024) return false;
    if (!PUSH_HOSTS.some((h) => h.test(u.hostname))) return false;
    return Buffer.from(x.keys.p256dh, 'base64url').length === 65 && Buffer.from(x.keys.auth, 'base64url').length === 16;
  } catch {
    return false;
  }
}

export type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: Buffer }) => Promise<{ status: number }>;

/** Send one notice. Resolves to 'gone' when the push service says the subscription is dead. */
export async function sendPush(sub: PushSubscriptionJSON, n: Notice, v: Vapid, fetcher: Fetch = fetch as unknown as Fetch): Promise<'ok' | 'gone' | 'failed'> {
  if (!validSubscription(sub)) return 'gone';
  const body = encryptPush(Buffer.from(JSON.stringify(n)), sub.keys);
  try {
    const r = await fetcher(sub.endpoint, {
      method: 'POST',
      headers: { authorization: vapidAuth(sub.endpoint, v), 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: '86400', urgency: n.tag === 'ask' || n.tag === 'drafts' ? 'high' : 'normal', topic: n.tag },
      body,
    });
    if (r.status === 404 || r.status === 410) return 'gone';
    return r.status >= 200 && r.status < 300 ? 'ok' : 'failed';
  } catch {
    return 'failed';
  }
}
