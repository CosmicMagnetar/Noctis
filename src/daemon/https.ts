import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';

/**
 * Phones only allow service workers, push and the mic on HTTPS. The easy private way is
 * `tailscale serve`, which gives this machine https://<name>.<tailnet>.ts.net and proxies it to the
 * local port. `KAIZEN_PUBLIC_URL` covers any other HTTPS front (Caddy, a tunnel).
 */

export interface HttpsStatus {
  /** The https:// address a phone should open, or null when there is none yet. */
  url: string | null;
  source: 'env' | 'tailscale' | null;
  tailscale: { installed: boolean; dnsName?: string; serving: boolean };
  /** What to run to get an address, when there is none. */
  command?: string;
  note?: string;
}

function tailscaleBinary(): string | undefined {
  if (process.env.KAIZEN_TAILSCALE) return existsSync(process.env.KAIZEN_TAILSCALE) ? process.env.KAIZEN_TAILSCALE : undefined;
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    for (const name of process.platform === 'win32' ? ['tailscale.exe'] : ['tailscale']) if (dir && existsSync(join(dir, name))) return join(dir, name);
  }
  const mac = '/Applications/Tailscale.app/Contents/MacOS/Tailscale';
  return process.platform === 'darwin' && existsSync(mac) ? mac : undefined;
}

const run = (bin: string, args: string[]) => new Promise<string>((ok) => execFile(bin, args, { timeout: 4000 }, (err, out) => ok(err ? '' : String(out))));

/** True for an address a phone can install from and get push on. */
export function isSecureUrl(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

let cache: { key: string; at: number; value: HttpsStatus } | undefined;

export async function httpsStatus(port: number, fresh = false): Promise<HttpsStatus> {
  const key = `${port}|${process.env.KAIZEN_PUBLIC_URL ?? ''}|${process.env.KAIZEN_TAILSCALE ?? ''}`;
  if (!fresh && cache && cache.key === key && Date.now() - cache.at < 30_000) return cache.value;
  const value = await detect(port);
  cache = { key, at: Date.now(), value };
  return value;
}

async function detect(port: number): Promise<HttpsStatus> {
  const bin = tailscaleBinary();
  const tailscale: HttpsStatus['tailscale'] = { installed: Boolean(bin), serving: false };
  const env = process.env.KAIZEN_PUBLIC_URL?.trim();
  if (env) {
    if (!isSecureUrl(env)) return { url: null, source: null, tailscale, note: 'KAIZEN_PUBLIC_URL must be an https:// address. A phone cannot install or get push over plain HTTP.' };
    return { url: new URL(env).origin, source: 'env', tailscale };
  }
  if (!bin) return { url: null, source: null, tailscale, note: 'Install Tailscale on this computer and your phone (https://tailscale.com/download), then run the command below.', command: `tailscale serve --bg ${port}` };
  try {
    const status = JSON.parse((await run(bin, ['status', '--json'])) || '{}') as { Self?: { DNSName?: string }; BackendState?: string };
    const dns = status.Self?.DNSName?.replace(/\.$/, '');
    if (dns) tailscale.dnsName = dns;
    if (!dns || status.BackendState !== 'Running') return { url: null, source: null, tailscale, note: 'Tailscale is installed but not connected. Sign in to it, then run the command below.', command: `tailscale up && tailscale serve --bg ${port}` };
    const serve = await run(bin, ['serve', 'status', '--json']);
    tailscale.serving = new RegExp(`(127\\.0\\.0\\.1|localhost):${port}\\b`).test(serve) && serve.includes(dns);
    const url = `https://${dns}`;
    if (!tailscale.serving) return { url: null, source: null, tailscale, command: `tailscale serve --bg ${port}`, note: `Run this once and your phone can open ${url} (HTTPS certificates must be on for your tailnet).` };
    return { url, source: 'tailscale', tailscale };
  } catch {
    return { url: null, source: null, tailscale, command: `tailscale serve --bg ${port}` };
  }
}

/** The link inside the QR code. The code rides in the fragment, which the browser never sends. */
export function pairingLink(base: string, code: string): string {
  if (!isSecureUrl(base)) throw new Error('Pairing needs an https:// address. Plain HTTP on the LAN cannot install the app, get push or use the mic.');
  return `${new URL(base).origin}/#pair=${code}`;
}
