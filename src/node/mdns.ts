import { spawn, type ChildProcess } from 'node:child_process';
import { lookup } from 'node:dns/promises';

/**
 * Bonjour / mDNS for `ellery connect`: a machine running it announces `_ellery._tcp`, and another
 * one on the same Wi-Fi finds it. It uses the tools the OS already has (`dns-sd` on macOS and
 * Windows with Bonjour, `avahi-publish` / `avahi-browse` on Linux), so there is no dependency. An
 * announcement is never trusted: joining still needs the person on the host to confirm a check code.
 */
export const SERVICE = '_ellery._tcp';

export interface MdnsHost {
  /** The instance name, usually the machine's short name. */
  name: string;
  host: string;
  port: number;
  /** TXT record: `id` (the machine's share id), `v`, `platform`. */
  txt: Record<string, string>;
}

/** `\032` → space, `\.` → `.`: both tools escape instance names this way. */
export function unescapeName(s: string): string {
  return s.replace(/\\(\d{3})/g, (_, d: string) => String.fromCharCode(Number(d))).replace(/\\(.)/g, '$1');
}

function txtPairs(parts: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of parts) {
    const i = p.indexOf('=');
    if (i <= 0) continue;
    const k = p.slice(0, i).toLowerCase();
    if (/^[a-z][a-z0-9-]{0,15}$/.test(k)) out[k] = p.slice(i + 1).slice(0, 64);
  }
  return out;
}

/** `dns-sd -B` lines: the instance names that were added (later removals win). */
export function parseDnsSdBrowse(out: string): string[] {
  const names = new Set<string>();
  for (const line of out.split('\n')) {
    const m = line.match(/^\S+\s+(Add|Rmv)\s+\d+\s+\d+\s+\S+\s+_ellery\._tcp\.\s+(.+?)\s*$/);
    if (!m) continue;
    if (m[1] === 'Add') names.add(m[2]!);
    else names.delete(m[2]!);
  }
  return [...names];
}

/** `dns-sd -L` output: "… can be reached at host.local.:4317 (interface 6)" then a line of TXT pairs. */
export function parseDnsSdLookup(out: string): { host: string; port: number; txt: Record<string, string> } | undefined {
  const lines = out.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i]!.match(/can be reached at (\S+?)\.?:(\d+)\b/);
    if (!m) continue;
    const next = lines[i + 1] ?? '';
    // TXT values with spaces come escaped as "\ ", so split on unescaped spaces only.
    const parts = next.startsWith(' ') ? next.trim().split(/(?<!\\) +/).map((p) => p.replace(/\\ /g, ' ')) : [];
    return { host: m[1]!, port: Number(m[2]), txt: txtPairs(parts) };
  }
  return undefined;
}

/** `avahi-browse -rpt` output: resolved lines start with "=" and are ;-separated. */
export function parseAvahi(out: string): MdnsHost[] {
  const found = new Map<string, MdnsHost>();
  for (const line of out.split('\n')) {
    if (!line.startsWith('=;')) continue;
    const f = line.split(';');
    if (f.length < 9 || f[2] !== 'IPv4' || f[4] !== SERVICE) continue;
    const port = Number(f[8]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    const txt = txtPairs([...(f.slice(9).join(';').matchAll(/"([^"]*)"/g))].map((m) => m[1]!));
    const name = unescapeName(f[3]!);
    found.set(`${name}|${f[7]}`, { name, host: f[7]!, port, txt });
  }
  return [...found.values()];
}

const which = (): 'dns-sd' | 'avahi' | undefined => (process.platform === 'linux' ? 'avahi' : process.platform === 'darwin' || process.platform === 'win32' ? 'dns-sd' : undefined);

/** Run a tool that never exits on its own; give back what it printed after `ms`. */
function collect(cmd: string, args: string[], ms: number, until?: (out: string) => boolean): Promise<string> {
  return new Promise((resolve) => {
    let out = '';
    let child: ChildProcess;
    const done = () => { clearTimeout(timer); try { child.kill(); } catch { /* gone */ } resolve(out); };
    const timer = setTimeout(done, ms);
    try {
      child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      clearTimeout(timer);
      return resolve('');
    }
    child.on('error', done);
    child.on('exit', () => { clearTimeout(timer); resolve(out); });
    child.stdout!.on('data', (c) => { out += c; if (out.length > 65_536 || until?.(out)) done(); });
  });
}

/**
 * Announce this machine until stopped. `ok` is false when the OS tool is missing (Windows without
 * Bonjour, Linux without Avahi): `ellery connect --to <address>` still works then.
 */
export function advertiseMdns(name: string, port: number, txt: Record<string, string>): { ok: boolean; stop: () => void } {
  const tool = which();
  if (!tool) return { ok: false, stop: () => undefined };
  const pairs = Object.entries(txt).map(([k, v]) => `${k}=${v}`);
  const clean = name.replace(/[^\w .-]/g, '').slice(0, 40) || 'computer';
  const args = tool === 'dns-sd' ? ['-R', clean, SERVICE, 'local', String(port), ...pairs] : ['-s', clean, SERVICE, String(port), ...pairs];
  let child: ChildProcess | undefined;
  let ok = true;
  try {
    child = spawn(tool === 'dns-sd' ? 'dns-sd' : 'avahi-publish', args, { stdio: 'ignore' });
    child.on('error', () => { ok = false; });
    child.unref();
  } catch {
    ok = false;
  }
  return { get ok() { return ok; }, stop: () => { try { child?.kill(); } catch { /* gone */ } } };
}

/** Find `_ellery._tcp` hosts on this network for about `ms`. Empty when the OS tool is missing. */
export async function browseMdns(ms = 2500): Promise<MdnsHost[]> {
  const tool = which();
  if (tool === 'avahi') return parseAvahi(await collect('avahi-browse', ['-rpt', SERVICE], ms + 2000));
  if (tool !== 'dns-sd') return [];
  const names = parseDnsSdBrowse(await collect('dns-sd', ['-B', SERVICE, 'local'], ms));
  const hosts = await Promise.all(names.slice(0, 16).map(async (name) => {
    const r = parseDnsSdLookup(await collect('dns-sd', ['-L', name, SERVICE, 'local'], 2000, (o) => /reached at[^\n]*\n[^\n]*\n/.test(o)));
    if (!r) return undefined;
    // macOS resolves .local names itself; take the IPv4 address so the URL works from anywhere here.
    const ip = await lookup(r.host, { family: 4 }).then((a) => a.address, () => undefined);
    return ip ? { name, host: ip, port: r.port, txt: r.txt } : undefined;
  }));
  return hosts.filter((h): h is MdnsHost => Boolean(h));
}
