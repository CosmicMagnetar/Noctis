import { enabled } from '../core/features.js';
import { hostname } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { agree, JOIN_TTL_MS, newKeys, type JoinStatus } from '../daemon/connect.js';
import { listDevices, publicDevice, revokeDevice } from '../daemon/devices.js';
import { shareThis, stopSharing } from '../daemon/pool.js';
import { qrEncode, qrTerminal } from '../daemon/qr.js';
import { loadToken, startServer } from '../daemon/server.js';
import { listNodes, unlinkNode } from '../node/client.js';
import { advertiseMdns, browseMdns, type MdnsHost } from '../node/mdns.js';
import { loadShare } from '../node/tunnel.js';

/**
 * `noctis connect`: one command for phones and other computers on the same Wi-Fi.
 *
 *   noctis connect               finds Noctis hosts here and offers to join one, else becomes the host
 *   noctis connect --here        be the host: phone QR, announced on the network, asks before a machine joins
 *   noctis connect <name>        join that host (or --to 192.168.1.20:4317 when it is not found)
 *   noctis connect list          paired phones and linked machines
 *   noctis connect revoke <id>   sign a phone out (dev-…) or forget a machine (its name)
 */
export interface ConnectOptions {
  repo: string;
  port: number;
  here?: boolean;
  to?: string;
  revoke?: string;
}

const short = () => hostname().split('.')[0]!;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function ask(q: string): Promise<string> {
  if (!process.stdin.isTTY) return '';
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(q)).trim();
  } finally {
    rl.close();
  }
}

export async function connect(args: string[], o: ConnectOptions): Promise<number> {
  const [sub, arg] = args;
  if (sub === 'list') return list();
  if (sub === 'revoke' || o.revoke) return revoke(o.revoke ?? arg);
  if (o.to) return join(parseTo(o.to));
  if (o.here) return host(o);

  const mine = (await loadShare()).id;
  console.log('Looking for Noctis on this network…');
  const found = (await browseMdns()).filter((h) => h.txt.id !== mine);
  if (sub) {
    const hit = found.find((h) => h.name.toLowerCase() === sub.toLowerCase()) ?? found.find((h) => h.name.toLowerCase().startsWith(sub.toLowerCase()));
    if (!hit) throw new Error(found.length ? `No host named ${sub}. Found: ${found.map((h) => h.name).join(', ')}.` : `No Noctis host found. Run "noctis connect --here" on it, or pass --to <address>:<port>.`);
    return join(hit);
  }
  if (!found.length || !process.stdin.isTTY) return host(o);
  found.forEach((h, i) => console.log(`  ${i + 1}) ${h.name.padEnd(20)} ${h.txt.platform ?? ''}  ${h.host}:${h.port}`));
  const pick = await ask(`Join one so it can send parts here [1${found.length > 1 ? `-${found.length}` : ''}], or press Enter to be the host on this machine: `);
  const h = found[Number(pick) - 1];
  return h ? join(h) : host(o);
}

export function parseTo(to: string): Pick<MdnsHost, 'name' | 'host' | 'port'> {
  const m = to.match(/^([\w.-]+)(?::(\d{1,5}))?$/);
  if (!m) throw new Error('Use --to <address>:<port>, e.g. --to 192.168.1.20:4317');
  return { name: m[1]!, host: m[1]!, port: Number(m[2] ?? 4317) };
}

// ---------- the host ----------

type Api = <T>(path: string, init?: RequestInit) => Promise<T>;

async function showPhone(api: Api): Promise<void> {
  const phone = await api<{ link: string; display: string; url: string; lan: boolean }>('/api/pair', { method: 'POST', body: '{}' }).catch((err: Error) => err);
  if (phone instanceof Error) {
    console.log(`\nPhone: ${phone.message}\n  The Noctis already running listens on this machine only. Stop it and run "noctis connect" again, or restart it with "noctis serve --host 0.0.0.0".`);
  } else {
    console.log(`\nPhone: scan with the camera (same Wi-Fi), or open ${phone.url} and type ${phone.display}.`);
    console.log(qrTerminal(qrEncode(phone.link)));
    console.log(`  Nothing to install. Works once, expires in 5 minutes. Then Share → Add to Home Screen.${phone.lan ? '\n  Notifications need an HTTPS address (tailscale serve); everything else works on this Wi-Fi.' : ''}`);
  }
}

async function host(o: ConnectOptions): Promise<number> {
  let port = o.port;
  let token: string;
  let close: (() => Promise<void>) | undefined;
  try {
    const s = await startServer({ repo: o.repo, port, host: '0.0.0.0' });
    ({ token, port } = s);
    close = s.close;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw err;
    token = await loadToken(o.repo); // Noctis is already serving: use that one
  }
  const base = `http://127.0.0.1:${port}`;
  const api = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
    const r = await fetch(base + path, { ...init, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' } });
    const j = (await r.json().catch(() => ({}))) as T & { error?: string };
    if (!r.ok) throw Object.assign(new Error(j.error ?? r.statusText), { status: r.status });
    return j;
  };
  await api('/api/connect/requests').catch((err: { status?: number }) => {
    throw new Error(err.status === 401 ? `Another Noctis (another project) is serving on port ${port}. Stop it, or pass --port.` : `Port ${port} is busy with something else. Pass --port.`);
  });

  console.log(`Noctis is connectable on this network (${short()}, port ${port}).`);
  if (enabled('phone')) await showPhone(api);

  const mdns = advertiseMdns(short(), port, { id: (await loadShare()).id, v: '1', platform: process.platform });
  console.log(`\nComputers: run "noctis connect" on the other one${mdns.ok ? '' : ` (this machine cannot announce itself, so pass --to <this address>:${port})`}. You will be asked here before it joins.`);
  console.log('Ctrl+C stops. Linked machines stay ("noctis connect list").');

  const seen = new Set<string>();
  const stop = () => { mdns.stop(); void close?.(); process.exit(0); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  for (;;) {
    await sleep(1000);
    const waiting = await api<{ rid: string; name: string; platform: string; ip: string; check: string }[]>('/api/connect/requests').catch(() => []);
    for (const r of waiting) {
      if (seen.has(r.rid)) continue;
      seen.add(r.rid);
      if (!process.stdin.isTTY) {
        console.log(`\n${r.name} (${r.ip}) asked to join, but there is no terminal here to allow it.`);
        continue;
      }
      const yes = /^y(es)?$/i.test(await ask(`\n${r.name} (${r.platform}, ${r.ip}) wants to join and take parts.\nIt should show the check code ${r.check}. Same code? Allow it [y/N] `));
      const d = await api<{ status: JoinStatus; node?: string; error?: string }>(`/api/connect/requests/${r.rid}`, { method: 'POST', body: JSON.stringify({ allow: yes }) }).catch((err: Error) => ({ status: 'failed' as const, error: err.message }));
      console.log(d.status === 'linked' ? `Linked ${d.node}. Kai can send it parts now.` : d.status === 'denied' ? 'Not allowed.' : `Could not link it: ${d.error ?? d.status}`);
    }
  }
}

// ---------- joining a host ----------

async function join(h: Pick<MdnsHost, 'name' | 'host' | 'port'>): Promise<number> {
  const share = await shareThis();
  const keys = newKeys();
  const base = `http://${h.host}:${h.port}`;
  const r = await fetch(`${base}/api/connect/join`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: short(), platform: process.platform, id: share.id, port: share.port, pub: keys.pub }),
    signal: AbortSignal.timeout(8000),
  }).catch(() => undefined);
  const j = (await r?.json().catch(() => ({}))) as { rid?: string; pub?: string; host?: string; error?: string };
  if (!r?.ok || !j.rid || !j.pub) {
    await stopSharing();
    throw new Error(r ? `${h.name}: ${j.error ?? r.statusText}` : `${h.name} did not answer at ${h.host}:${h.port}.`);
  }
  // The host is "first" in the key order on both ends.
  const { code, check } = agree(keys.priv, j.pub, j.pub, keys.pub);
  share.pair(code);
  console.log(`Asking ${j.host ?? h.name} to let this machine join.\n\n  Check code: ${check}\n\nAllow it there if it shows the same code.`);
  const until = Date.now() + JOIN_TTL_MS + 5000;
  while (Date.now() < until) {
    await sleep(1000);
    const s = (await fetch(`${base}/api/connect/join/${j.rid}`).then((x) => x.json()).catch(() => undefined)) as { status: JoinStatus; node?: string; error?: string } | undefined;
    if (!s || s.status === 'waiting') continue;
    if (s.status === 'linked') {
      console.log(`Joined ${j.host ?? h.name} as "${s.node}". It can send parts here while this runs; Ctrl+C stops sharing (the link stays).`);
      return new Promise(() => {});
    }
    await stopSharing();
    throw new Error(s.status === 'denied' ? 'The host did not allow it.' : s.status === 'expired' ? 'Nobody answered on the host in time. Try again.' : `Linking failed: ${s.error ?? s.status}`);
  }
  await stopSharing();
  throw new Error('Nobody answered on the host in time. Try again.');
}

// ---------- list and revoke ----------

async function list(): Promise<number> {
  const phones = (await listDevices()).map(publicDevice);
  const nodes = await listNodes();
  console.log(phones.length ? 'Phones:' : 'No paired phones.');
  for (const d of phones) console.log(`  ${d.id}  ${d.name.padEnd(20)} paired ${new Date(d.at).toLocaleDateString()}${d.seen ? `, seen ${new Date(d.seen).toLocaleString()}` : ''}`);
  console.log(nodes.length ? 'Machines:' : 'No linked machines.');
  for (const n of nodes) console.log(`  ${n.name.padEnd(20)} ${n.tunnel ? `${n.tunnel.host}:${n.tunnel.port}` : n.url}`);
  if (phones.length || nodes.length) console.log('Revoke one: noctis connect revoke <dev-id | machine name>');
  return 0;
}

async function revoke(what: string | undefined): Promise<number> {
  if (!what) throw new Error('Usage: noctis connect revoke <dev-id | machine name>');
  const ok = /^dev-[a-f0-9]{8}$/.test(what) ? await revokeDevice(what) : await unlinkNode(what);
  console.log(ok ? `Revoked ${what}.` : `Nothing called ${what}. See "noctis connect list".`);
  return ok ? 0 : 1;
}
