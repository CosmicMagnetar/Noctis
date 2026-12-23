import { createSocket } from 'node:dgram';
import { networkInterfaces } from 'node:os';

/**
 * Finding Noctis machines on the same network: a small UDP announcement every two seconds. It holds
 * only a random id, the machine's short name, its OS and a port. Nothing here is trusted: a fake
 * announcement leads to a TLS handshake that fails without the pairing code or the link's key.
 */
export const DISCOVER_PORT = Number(process.env.KAIZEN_DISCOVER_PORT) || 43171;
const GROUP = '239.255.43.17';
const MAGIC = 'kaizen1';

export interface Announce {
  id: string;
  name: string;
  platform: string;
  port: number;
  /** Showing a pairing code right now. */
  pairing: boolean;
}
export interface Beacon extends Announce {
  host: string;
}

export function encode(a: Announce): Buffer {
  return Buffer.from(JSON.stringify({ k: MAGIC, ...a }));
}

export function decode(buf: Buffer, host: string): Beacon | undefined {
  if (buf.length > 512) return undefined;
  try {
    const j = JSON.parse(buf.toString('utf8')) as Record<string, unknown>;
    if (j.k !== MAGIC || !/^[0-9a-f]{16}$/.test(String(j.id)) || !Number.isInteger(j.port) || (j.port as number) < 1 || (j.port as number) > 65535) return undefined;
    return { id: String(j.id), name: String(j.name ?? '').replace(/[^\w .-]/g, '').slice(0, 40) || 'computer', platform: String(j.platform ?? '').replace(/[^a-z0-9]/gi, '').slice(0, 12), port: j.port as number, pairing: j.pairing === true, host };
  } catch {
    return undefined;
  }
}

function broadcasts(): string[] {
  const out = new Set(['255.255.255.255']);
  for (const list of Object.values(networkInterfaces())) {
    for (const i of list ?? []) {
      if (i.family !== 'IPv4' || i.internal) continue;
      const ip = i.address.split('.').map(Number);
      const mask = i.netmask.split('.').map(Number);
      out.add(ip.map((b, n) => (b | (~mask[n]! & 255)) >>> 0).join('.'));
    }
  }
  return [...out];
}

/** Announce until stopped. Failing to announce never fails sharing: the address can be typed instead. */
export function advertise(what: () => Announce): () => void {
  const s = createSocket({ type: 'udp4', reuseAddr: true });
  s.on('error', () => undefined);
  let timer: NodeJS.Timeout | undefined;
  s.bind(0, () => {
    try { s.setBroadcast(true); s.setMulticastTTL(1); } catch { /* not supported here */ }
    const send = () => {
      const m = encode(what());
      for (const to of [GROUP, '127.0.0.1', ...broadcasts()]) s.send(m, DISCOVER_PORT, to, () => undefined);
    };
    send();
    timer = setInterval(send, 2000);
    timer.unref();
  });
  s.unref();
  return () => {
    clearInterval(timer);
    try { s.close(); } catch { /* already closed */ }
  };
}

/** Listen for announcements. Stops early when `until` is satisfied. */
export function discover(ms = 4500, until?: (b: Beacon) => boolean): Promise<Beacon[]> {
  return new Promise((resolve) => {
    const found = new Map<string, Beacon>();
    const s = createSocket({ type: 'udp4', reuseAddr: true });
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { s.close(); } catch { /* already closed */ }
      resolve([...found.values()].sort((a, b) => a.name.localeCompare(b.name)));
    };
    const timer = setTimeout(finish, ms);
    s.on('error', finish);
    s.on('message', (m, from) => {
      const b = decode(m, from.address);
      if (!b) return;
      // The same machine heard over loopback and Wi-Fi: keep the address that works from elsewhere.
      const had = found.get(b.id);
      found.set(b.id, had && b.host.startsWith('127.') ? { ...b, host: had.host } : b);
      if (found.size >= 64 || until?.(b)) finish();
    });
    s.bind(DISCOVER_PORT, () => { try { s.addMembership(GROUP); } catch { /* broadcast still works */ } });
  });
}

export async function findDevice(id: string, ms = 4500): Promise<Beacon | undefined> {
  return (await discover(ms, (b) => b.id === id)).find((b) => b.id === id);
}
