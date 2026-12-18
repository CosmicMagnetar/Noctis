import type { IncomingMessage, ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { listNodes, nodeInfo, pairNode } from '../node/client.js';
import { discover } from '../node/discover.js';
import { localResources } from '../node/pool.js';
import { ensureWorkspace, nodeRoutes } from '../node/serve.js';
import { loadShare, revokeHub, startShare, type Share } from '../node/tunnel.js';

/** The device pool in the app: what every machine has free, sharing this one, and pairing others. */
let share: Promise<Share> | undefined;
let code: { code: string; expires: number } | undefined;

const workspace = () => process.env.KAIZEN_NODE_DIR ?? join(homedir(), 'kaizen-node');

/** Start sharing this computer (once per process). Parts run in their own workspace, never in the open project. */
export function shareThis(opts: { port?: number; host?: string; beacon?: boolean } = {}): Promise<Share> {
  share ??= (async () => {
    await ensureWorkspace(workspace());
    return startShare(nodeRoutes(workspace()), opts);
  })();
  share.catch(() => { share = undefined; });
  return share;
}

export async function stopSharing(): Promise<void> {
  const s = await share?.catch(() => undefined);
  share = undefined;
  code = undefined;
  await s?.close();
}

/** Routes under /api/pool. Only the computer's own token reaches them (a phone is refused before this). */
export async function poolRoutes(req: IncomingMessage, res: ServerResponse, url: URL, body: () => Promise<any>): Promise<boolean> {
  if (!url.pathname.startsWith('/api/pool')) return false;
  const path = url.pathname.slice('/api/pool'.length);
  const json = (status: number, b: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    res.end(JSON.stringify(b));
    return true;
  };
  if (req.method === 'GET' && path === '') {
    const s = await share?.catch(() => undefined);
    const nodes = await listNodes();
    const [self, infos, saved] = await Promise.all([localResources(), Promise.all(nodes.map((n) => nodeInfo(n))), loadShare()]);
    const open = s?.pairing();
    return json(200, {
      self: { platform: process.platform, resources: self },
      nodes: nodes.map((n, i) => ({ name: n.name, paired: Boolean(n.tunnel), up: Boolean(infos[i]), platform: infos[i]?.platform, harnesses: infos[i]?.harnesses ?? [], resources: infos[i]?.abilities?.resources, models: infos[i]?.abilities?.localModels ?? [] })),
      share: { on: Boolean(s), port: s?.port, code: open ? code?.code : undefined, expires: open?.expires, hubs: saved.hubs.map(({ id, name, at }) => ({ id, name, at })) },
    });
  }
  if (req.method === 'POST' && path === '/find') {
    const mine = (await loadShare()).id;
    const known = new Set((await listNodes()).flatMap((n) => (n.tunnel ? [n.tunnel.device] : [])));
    return json(200, (await discover()).filter((b) => b.id !== mine).map((b) => ({ ...b, linked: known.has(b.id) })));
  }
  if (req.method === 'POST' && path === '/pair') {
    const b = await body();
    const host = String(b.host ?? '');
    const port = Number(b.port);
    const id = String(b.id ?? '');
    if (!/^[\w.-]{1,120}$/.test(host) || !Number.isInteger(port) || port < 1 || port > 65535 || !/^[0-9a-f]{16}$/.test(id)) return json(400, { error: 'Pick a machine first.' });
    const info = await pairNode(String(b.name ?? ''), { id, host, port }, String(b.code ?? ''));
    return json(200, { name: b.name, platform: info.platform, harnesses: info.harnesses });
  }
  if (req.method === 'POST' && path === '/share') {
    if ((await body()).on !== true) {
      await stopSharing();
      return json(200, { on: false });
    }
    const s = await shareThis();
    code = s.pair();
    return json(200, { on: true, port: s.port, ...code });
  }
  const hm = path.match(/^\/hubs\/([0-9a-f]{16})$/);
  if (req.method === 'DELETE' && hm) return json(200, { removed: await revokeHub(hm[1]!) });
  return json(404, { error: 'not found' });
}
