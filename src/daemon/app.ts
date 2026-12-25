import { enabled } from '../core/features.js';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { basename, dirname, join } from 'node:path';
import { assetsDir } from '../cli/pet.js';
import { GitMissingError, repoRoot } from '../core/git.js';
import { kaizenHome, linkNode, listNodes, nodeInfo, unlinkNode } from '../node/client.js';
import { CODEX_ROW, SPRITE_ROWS, useMascot } from '../cli/kai.js';
import { loadLooks, LOOK_PARTS, saveLook } from '../core/looks.js';
import { DEFAULT_OFFICE, loadOffice, OFFICE_CHOICES, saveOffice } from '../core/officeConfig.js';
import { KAI_MASCOT, loadMascot, MASCOT_PARTS, saveMascot } from '../core/mascot.js';
import { nativeDef, saveAgent } from '../agents/registry.js';
import { setKey } from '../core/keys.js';
import { AgentSetup, isSetupAgent } from '../core/agent-setup.js';
import { TIERS, type TierModels } from '../core/tiers.js';
import { authorise } from './devices.js';
import { poolRoutes } from './pool.js';
import { phonePublicRoutes, phoneRoutes } from './phone.js';
import { connectPublicRoutes, connectRoutes } from './connect.js';

/**
 * The app around the per-project server: the UI files, several projects in one window, linked
 * nodes and first-run setup. Project requests carry `x-kaizen-project: <id>` and are handed to
 * that project's own handler; without it they go to the project the server was started in.
 */

export interface Project {
  id: string;
  name: string;
  path: string;
}

export const projectId = (path: string) => createHash('sha1').update(path).digest('hex').slice(0, 10);
const projectsFile = () => join(kaizenHome(), 'projects.json');
const setupFile = () => join(kaizenHome(), 'setup.json');

export async function listProjects(current: string): Promise<Project[]> {
  let saved: Project[] = [];
  try {
    saved = existsSync(projectsFile()) ? ((JSON.parse(await readFile(projectsFile(), 'utf8')) as { projects?: Project[] }).projects ?? []) : [];
  } catch {
    saved = [];
  }
  const all = [{ id: projectId(current), name: basename(current), path: current }, ...saved.filter((p) => p.path !== current && existsSync(join(p.path, '.git')))];
  return all;
}

export async function addProject(current: string, path: string): Promise<Project> {
  const root = await repoRoot(path).catch((err) => {
    if (err instanceof GitMissingError) throw err;
    throw new Error('That folder is not inside a git repository.');
  });
  const p = { id: projectId(root), name: basename(root), path: root };
  const all = (await listProjects(current)).filter((x) => x.path !== current && x.path !== root);
  await mkdir(kaizenHome(), { recursive: true });
  await writeFile(projectsFile(), JSON.stringify({ projects: [p, ...all].slice(0, 30) }, null, 2));
  return p;
}

export function uiDir(): string {
  return join(dirname(assetsDir()), 'ui');
}

/** The 3D office: vendored three.js and its models, every file listed once at start (no path from the request reaches the disk). */
function office3dFiles(): Record<string, string> {
  const out: Record<string, string> = { '/office3d.js': 'office3d.js', '/office3d.css': 'office3d.css', '/looks3d.js': 'looks3d.js', '/chibi.js': 'chibi.js' };
  for (const dir of ['vendor/three', 'office3d/models', 'office3d/furniture']) {
    const abs = join(uiDir(), dir);
    if (!existsSync(abs)) continue;
    for (const f of readdirSync(abs)) if (/^[\w.-]+\.(js|glb|gltf|bin|obj|mtl|png)$/.test(f)) out[`/${dir}/${f}`] = `${dir}/${f}`;
  }
  return out;
}

const STATIC: Record<string, string> = {
  '/launch': 'launch.html', '/launch.html': 'launch.html', '/launch.css': 'launch.css', '/launch.js': 'launch.js',
  '/': 'index.html', '/app.css': 'app.css', '/app.js': 'app.js', '/office.css': 'office.css', '/office.js': 'office.js', '/mascot.js': 'mascot.js', '/portrait-layers.js': 'portrait-layers.js', '/face.js': 'face.js', '/face.css': 'face.css', '/map.css': 'map.css', '/map.js': 'map.js',
  '/studio.css': 'studio.css', '/call.js': 'call.js', '/speech.js': 'speech.js', '/call-mic.js': 'call-mic.js', '/pool.js': 'pool.js', '/work.js': 'work.js', '/live.js': 'live.js', '/live.css': 'live.css', '/result.js': 'result.js', '/result.css': 'result.css', '/fuel.js': 'fuel.js', '/crew.js': 'crew.js', '/keys.js': 'keys.js', '/work.css': 'work.css',
  '/studio/kai-reactions.webp': 'studio/kai-reactions.webp',
  ...Object.fromEntries(['room', ...['kai', 'claude', 'codex', 'opencode', 'hermes', 'gemini', 'aider', 'goose', 'qwen', 'other'].flatMap((n) => [n, `${n}-face`])].map((n) => [`/studio/${n}.webp`, `studio/${n}.webp`])),
  // The installable phone app: manifest, service worker, its own script and the icons.
  '/phone.js': 'phone.js', '/sw.js': 'sw.js', '/manifest.webmanifest': 'manifest.webmanifest',
  ...office3dFiles(),
  '/icons/noctis.svg': 'icons/noctis.svg', '/icons/logo.svg': 'icons/logo.svg', '/icons/kai-mark.svg': 'icons/kai-mark.svg', '/icons/icon-180.png': 'icons/icon-180.png', '/icons/icon-192.png': 'icons/icon-192.png', '/icons/icon-512.png': 'icons/icon-512.png', '/icons/maskable-512.png': 'icons/maskable-512.png',
};
const TYPES: Record<string, string> = { html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', webmanifest: 'application/manifest+json', png: 'image/png', webp: 'image/webp', svg: 'image/svg+xml', glb: 'model/gltf-binary', gltf: 'model/gltf+json', bin: 'application/octet-stream', obj: 'text/plain; charset=utf-8', mtl: 'text/plain; charset=utf-8' };
/** No inline script or style, no outside hosts: the page can only talk to this server. */
export const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self' blob:; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(body));
}

async function body(req: IncomingMessage): Promise<any> {
  let raw = '';
  for await (const c of req) {
    raw += c;
    if (raw.length > 16_384) throw new Error('Request too large.');
  }
  return raw ? JSON.parse(raw) : {};
}

const FREE_TRIO: TierModels = { light: 'nvidia/nemotron-3.5-lightning:free', medium: 'nvidia/nemotron-3.5-super-vl:free', hard: 'recursive/flint-v1.0:free' };

function cleanModels(m: Record<string, unknown>): TierModels {
  const out = {} as TierModels;
  for (const t of TIERS) {
    const v = String(m[t] ?? '').trim();
    if (!/^[\w.~-]+(\/[\w.:~-]+)+$/.test(v) || v.length > 120) throw new Error(`${t}: give a model id such as ${FREE_TRIO[t]}`);
    out[t] = v;
  }
  return out;
}

async function nativeState() {
  const n = await nativeDef();
  return { models: n?.models ?? FREE_TRIO, freeOnly: n ? n.freeOnly === true : true, configured: Boolean(n), hasKey: Boolean(process.env[n?.apiKeyEnv ?? 'OPENROUTER_API_KEY']) };
}

export type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

const GZIP = new Set(['glb', 'gltf', 'bin', 'obj']);
const zipped = new Map<string, { mtime: number; body: Buffer }>();
/** A file's gzipped bytes, kept until the file changes. */
async function gzipped(path: string): Promise<Buffer> {
  const mtime = (await stat(path)).mtimeMs;
  const hit = zipped.get(path);
  if (hit && hit.mtime === mtime) return hit.body;
  const body = gzipSync(await readFile(path));
  zipped.set(path, { mtime, body });
  return body;
}

export function createApp(repo: string, token: string, perProject: (repo: string) => Handler, agentSetup = new AgentSetup()): Handler {
  const voiceCalls = enabled('voice');
  const handlers = new Map<string, Handler>([[projectId(repo), perProject(repo)]]);
  return async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://local');
    try {
      if (req.method === 'GET' && url.pathname === '/features.js') {
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
        const on = [...(voiceCalls ? ['voiceCalls'] : []), ...(enabled('office') ? ['office'] : []), ...(enabled('phone') ? ['phone'] : [])];
        return void res.end(on.map((f) => `document.documentElement.dataset.${f} = 'true';`).join('\n'));
      }
      const file = req.method === 'GET' ? STATIC[url.pathname] : undefined;
      if (file) {
        const ext = file.split('.').pop()!;
        const head = { 'content-type': TYPES[ext]!, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', ...(ext === 'html' || file === 'sw.js' ? { 'content-security-policy': CSP } : {}) };
        // 3D models are big and squeeze well (the chibi kit goes from about 3.7 MB to 1.7 MB): send them gzipped.
        // Read before the headers go out, so a missing file is a clean error and never a crash.
        if (GZIP.has(ext) && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) {
          const body = await gzipped(join(uiDir(), file));
          res.writeHead(200, { ...head, 'content-encoding': 'gzip', vary: 'accept-encoding' });
          return void res.end(body);
        }
        const body = await readFile(join(uiDir(), file));
        res.writeHead(200, head);
        return void res.end(body);
      }
      if (req.method === 'GET' && url.pathname === '/kai.json') {
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'public, max-age=86400' });
        return void res.end(JSON.stringify({ rows: SPRITE_ROWS.map((r) => ({ state: r.state, frames: r.timing.length, timing: r.timing })), emote: CODEX_ROW }));
      }
      // Webhooks bring their automation's own token; the project handler checks it.
      const isHook = url.pathname.startsWith('/api/hooks/');
      if (await phonePublicRoutes(req, res, url)) return;
      if (await connectPublicRoutes(req, res, url)) return;
      const who = url.pathname.startsWith('/api/') && !isHook ? await authorise(req, token) : undefined;
      if (url.pathname.startsWith('/api/') && !isHook && !who) return json(res, 401, { error: 'Enter the token printed by "noctis serve", or pair this phone.' });
      if (!voiceCalls && ['/api/call', '/api/voice/engines', '/api/voice/speak'].includes(url.pathname)) {
        return json(res, 404, { error: 'Not found.' });
      }
      if (who && (await phoneRoutes(req, res, url, who))) return;
      if (who && (await connectRoutes(req, res, url, who))) return;
      // A phone is a remote: it talks, approves and answers. Linking machines, adding folders and
      // the node protocol stay with the computer's own token.
      if (who?.kind === 'device' && (url.pathname.startsWith('/api/node/') || url.pathname === '/api/agent-setup' || url.pathname.startsWith('/api/pool') || ((url.pathname.startsWith('/api/nodes') || url.pathname === '/api/projects' || url.pathname === '/api/setup' || url.pathname === '/api/native' || url.pathname === '/api/profiles' || url.pathname === '/api/voice/engines') && req.method !== 'GET'))) {
        return json(res, 403, { error: 'Do this on your computer.' });
      }

      if (await poolRoutes(req, res, url, () => body(req))) return;
      if (url.pathname === '/api/projects') {
        if (req.method === 'POST') {
          const p = await addProject(repo, String((await body(req)).path ?? ''));
          return json(res, 200, p);
        }
        return json(res, 200, (await listProjects(repo)).map((p, i) => ({ ...p, current: i === 0 })));
      }
      if (url.pathname === '/api/nodes') {
        if (req.method === 'POST') {
          const b = await body(req);
          const info = await linkNode(String(b.name ?? ''), String(b.url ?? ''), String(b.token ?? ''));
          return json(res, 200, { name: b.name, platform: info.platform, harnesses: info.harnesses });
        }
        const nodes = await listNodes();
        // Never send tokens back to the page.
        return json(res, 200, await Promise.all(nodes.map(async (n) => { const i = await nodeInfo(n); return { name: n.name, url: n.url, up: Boolean(i), platform: i?.platform, harnesses: i?.harnesses ?? [] }; })));
      }
      const nm = url.pathname.match(/^\/api\/nodes\/([a-z0-9-]+)$/);
      if (nm && req.method === 'DELETE') return json(res, 200, { removed: await unlinkNode(nm[1]!) });
      if (url.pathname === '/api/mascot') {
        // The person's mascot, for everyone's app on this machine. Kai is the default.
        if (req.method === 'POST') {
          const m = await saveMascot(await body(req));
          useMascot(m);
          return json(res, 200, { mascot: m, parts: MASCOT_PARTS, kai: KAI_MASCOT });
        }
        return json(res, 200, { mascot: loadMascot(), parts: MASCOT_PARTS, kai: KAI_MASCOT });
      }
      if (url.pathname === '/api/office') {
        // How the 3D office room looks. POST the settings; null goes back to the default.
        if (req.method === 'POST') {
          const b = await body(req);
          return json(res, 200, { office: await saveOffice(b?.office === null ? null : b?.office), choices: OFFICE_CHOICES, defaults: DEFAULT_OFFICE });
        }
        return json(res, 200, { office: loadOffice(), choices: OFFICE_CHOICES, defaults: DEFAULT_OFFICE });
      }
      if (url.pathname === '/api/looks') {
        // How each agent looks in the 3D office. POST { agent, look } saves one; look: null resets it.
        if (req.method === 'POST') {
          const b = await body(req);
          return json(res, 200, { looks: await saveLook(b?.agent, b?.look === null ? null : b?.look), parts: LOOK_PARTS });
        }
        return json(res, 200, { looks: loadLooks(), parts: LOOK_PARTS });
      }
      if (url.pathname === '/api/native') {
        // The built-in agent: which models it uses, and its key (write only: a key is never sent back).
        if (req.method === 'POST') {
          const b = await body(req);
          if (b.models) await saveAgent('ellery', { name: 'Noctis', native: { models: cleanModels(b.models), apiKeyEnv: 'OPENROUTER_API_KEY', freeOnly: b.freeOnly === true } });
          const kept = typeof b.key === 'string' ? (await setKey('OPENROUTER_API_KEY', b.key.trim())).kept : undefined;
          return json(res, 200, { ...(await nativeState()), kept });
        }
        return json(res, 200, await nativeState());
      }
      if (url.pathname === '/api/agent-setup') {
        // Install Claude or Codex, or sign in to it, when the person presses the button.
        if (req.method === 'POST') {
          const b = await body(req);
          if (!isSetupAgent(b.agent) || !['install', 'sign-in', 'stop'].includes(b.action)) return json(res, 400, { error: 'Choose Claude or Codex, and what to do.' });
          if (b.action === 'stop') agentSetup.stop(b.agent);
          else agentSetup.start(b.agent, b.action);
        }
        return json(res, 200, { claude: agentSetup.state('claude'), codex: agentSetup.state('codex') });
      }
      if (url.pathname === '/api/setup') {
        if (req.method === 'POST') {
          await mkdir(kaizenHome(), { recursive: true });
          await writeFile(setupFile(), JSON.stringify({ done: true, at: new Date().toISOString() }));
        }
        return json(res, 200, { done: existsSync(setupFile()) });
      }

      // Everything else belongs to one project.
      const id = String(req.headers['x-kaizen-project'] ?? '') || projectId(repo);
      let h = handlers.get(id);
      if (!h) {
        const p = (await listProjects(repo)).find((x) => x.id === id);
        if (!p) return json(res, 404, { error: 'Unknown project. Add it first.' });
        h = perProject(p.path);
        handlers.set(id, h);
      }
      return h(req, res);
    } catch (err) {
      return json(res, 400, { error: (err as Error).message });
    }
  };
}
