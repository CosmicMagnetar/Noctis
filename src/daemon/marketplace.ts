import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
import type { IncomingMessage } from 'node:http';

type Provider = 'codex' | 'claude';
type Runner = (provider: Provider, args: string[]) => Promise<string>;
type Plugin = { id: string; name: string; marketplace: string; installed: boolean; description: string };
const selector = /^([a-zA-Z0-9][a-zA-Z0-9._-]{0,127})@([a-zA-Z0-9][a-zA-Z0-9._-]{0,127})$/;

export function localMarketplace(req: IncomingMessage): boolean {
  const host = req.headers.host ?? '';
  return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')
    && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host)
    && !req.headers.forwarded && !req.headers['x-forwarded-for']
    && (!req.headers.origin || req.headers.origin === 'http://' + host || req.headers.origin === 'https://' + host);
}

const native: Runner = async (provider, args) => {
  try {
    // Keep the current project's configuration out of user-level marketplace decisions.
    const child = promisify(execFile)(provider, args, {
      cwd: homedir(), timeout: args[1] === 'list' ? 90000 : 120000, maxBuffer: 16 * 1024 * 1024,
    });
    child.child.stdin?.end();
    return (await child).stdout;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('Install the ' + provider + ' CLI on this computer first.');
    // CLI errors can contain credentials, local paths, or plugin-controlled text.
    throw new Error('Could not ' + (args[1] === 'list' ? 'list' : 'install') + ' plugins. Check your ' + provider + ' CLI version, sign-in and marketplace permissions.');
  }
};

function providerName(value: unknown): Provider {
  if (value !== 'codex' && value !== 'claude') throw new Error('Choose Codex or Claude Code.');
  return value;
}

export async function marketplace(value: unknown, run = native): Promise<Plugin[]> {
  const provider = providerName(value);
  const raw = await run(provider, ['plugin', 'list', '--json', '--available']);
  let data;
  try { data = JSON.parse(raw); } catch { throw new Error('Update the CLI to a version supporting JSON plugin lists.'); }
  if (!Array.isArray(data?.installed) || !Array.isArray(data?.available)) throw new Error('Unsupported plugin list format.');
  const plugins = new Map<string, Plugin>();
  for (const installed of [false, true]) {
    for (const item of installed ? data.installed : data.available) {
      const id = item?.pluginId ?? item?.id;
      const match = typeof id === 'string' && selector.exec(id);
      if (!match || (!installed && item.installPolicy && item.installPolicy !== 'AVAILABLE')) continue;
      const description = typeof item.description === 'string' ? item.description.slice(0, 1000) : '';
      plugins.set(id, { id, name: match[1]!, marketplace: match[2]!, installed: installed || item.installed === true,
        description: description || plugins.get(id)?.description || '' });
    }
  }
  return [...plugins.values()].sort((a,b) => a.id.localeCompare(b.id));
}

const pending = new Set<Provider>();
export async function installPlugin(body: {provider?: unknown; id?: unknown; confirm?: unknown}, run = native) {
  const provider = providerName(body?.provider);
  const id = body.id;
  if (body.confirm !== true || typeof id !== 'string' || !selector.test(id)) throw new Error('Confirm a valid plugin to install.');
  if (pending.has(provider)) throw new Error('Wait for the current installation to finish.');
  pending.add(provider);
  try {
    const plugin = (await marketplace(provider, run)).find(p => p.id === id);
    if (!plugin) throw new Error('Plugin unavailable. Refresh the library.');
    if (plugin.installed) return { ok: true, message: 'Already installed.' };
    await run(provider, ['plugin', provider === 'claude' ? 'install' : 'add', id]);
    return { ok: true, message: 'Installed. Start a new agent session to use this plugin.' };
  } finally { pending.delete(provider); }
}
