import { randomBytes } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { availableHarnesses } from '../adapters/index.js';
import { startAskServer } from '../core/ask.js';
import { ollamaHost } from '../core/chat.js';
import { applyProfiles, scanCapabilities, summarizeCapabilities } from '../core/capabilities.js';
import { loadProfiles } from '../core/profiles.js';
import { loadConfig, type KaizenConfig } from '../core/config.js';
import { dropDraft, draftsDir, listDrafts, sendDraft } from '../core/drafts.js';
import { MCP_AGENTS } from '../core/manager.js';
import { deviceSpec } from '../daemon/device.js';
import { loadDevice, scanAbilities } from './abilities.js';
import { kaizenVersion } from '../core/doctor.js';
import { bundleCommit, fetchBundle, hasCommit, revParse } from '../core/git.js';
import { decide } from '../core/review.js';
import { routeOrForge } from '../core/forge.js';
import { executeRun } from '../core/run.js';
import { RunStore } from '../core/store.js';
import type { HarnessId } from '../core/types.js';
import type { NodeInfo, NodeRunRequest, NodeStreamLine } from './protocol.js';

const BUNDLE_LIMIT = 200 * 1024 * 1024;
const KINDS = ['plan', 'implement', 'debug', 'mechanical', 'review', 'explain'];
const nodeName = (config: KaizenConfig) => config.nodeName ?? hostname().split('.')[0]!.toLowerCase();

async function readRaw(req: IncomingMessage, limit: number): Promise<Buffer> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new Error('Bundle too large.');
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

async function readJson(req: IncomingMessage, limit = 256_000): Promise<any> {
  const raw = await readRaw(req, limit);
  return raw.length ? JSON.parse(raw.toString('utf8')) : {};
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

/**
 * The node side: routes under /api/node/, mounted by the normal server after its token check.
 * Returns false for paths it does not own.
 */
export function nodeRoutes(repo: string) {
  const store = new RunStore(repo);
  const answers = new Map<string, (a: string) => void>();
  const bundles = new Map<string, string>(); // run id -> base commit, for runs with a result to collect

  return async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> => {
    if (!url.pathname.startsWith('/api/node/')) return false;
    const path = url.pathname.slice('/api/node'.length);

    if (req.method === 'GET' && path === '/info') {
      const [available, config] = await Promise.all([availableHarnesses(repo), loadConfig(repo)]);
      const caps = summarizeCapabilities(applyProfiles(await scanCapabilities(available, repo), await loadProfiles(config)));
      const abilities = await scanAbilities({ harnesses: [...available], resources: true });
      const info: NodeInfo = { name: nodeName(config), platform: process.platform, kaizen: kaizenVersion(), harnesses: [...available], capabilities: caps, abilities };
      json(res, 200, info);
      return true;
    }

    // This machine's local models, for a hub that has none (its GPU, our chat).
    if (path === '/llm' || path === '/llm/chat') {
      const host = ollamaHost();
      const models = await fetch(`${host}/api/tags`, { signal: AbortSignal.timeout(1500) }).then(async (r) => ((await r.json()) as { models?: Array<{ name: string }> }).models?.map((m) => m.name) ?? [], () => [] as string[]);
      if (req.method === 'GET' && path === '/llm') return json(res, 200, { models }), true;
      if (req.method !== 'POST') return json(res, 405, { error: 'POST a chat.' }), true;
      const b = await readJson(req, 2_000_000);
      if (!models.includes(String(b.model))) return json(res, 404, { error: 'That model is not on this machine.' }), true;
      const ac = new AbortController();
      res.on('close', () => ac.abort());
      const r = await fetch(`${host}/api/chat`, { method: 'POST', signal: ac.signal, body: JSON.stringify({ model: b.model, messages: b.messages, options: b.options, stream: true, think: false }) });
      res.writeHead(r.status, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
      try {
        if (r.body) for await (const c of r.body as unknown as AsyncIterable<Uint8Array>) res.write(c);
      } catch { /* the hub hung up */ }
      res.end();
      return true;
    }

    if (req.method === 'GET' && path === '/has') {
      json(res, 200, { has: await hasCommit(repo, url.searchParams.get('commit') ?? '') });
      return true;
    }

    if (req.method === 'PUT' && path === '/bundle') {
      const dir = await mkdtemp(join(tmpdir(), 'kaizen-in-'));
      try {
        const file = join(dir, 'in.bundle');
        await writeFile(file, await readRaw(req, BUNDLE_LIMIT));
        const head = await fetchBundle(repo, file, `kaizen-in/${randomBytes(4).toString('hex')}`);
        json(res, 200, { head });
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/answer') {
      const body = await readJson(req);
      const done = answers.get(String(body.id ?? ''));
      if (!done) return json(res, 404, { error: 'That question is no longer waiting.' }), true;
      done(String(body.text ?? '').slice(0, 8000));
      json(res, 200, { ok: true });
      return true;
    }

    // Device drafts held here: the hub (and the phone through it) lists and approves them with this node's token.
    if (req.method === 'GET' && path === '/drafts') {
      const all = await listDrafts({ status: url.searchParams.get('all') ? undefined : 'pending' });
      json(res, 200, all.filter((d) => d.connector === 'device'));
      return true;
    }
    const dm = path.match(/^\/drafts\/(d-[a-z0-9]{6,16})\/(send|drop)$/);
    if (req.method === 'POST' && dm) {
      const [, id, action] = dm;
      const d = (await listDrafts()).find((x) => x.id === id && x.connector === 'device');
      if (!d) return json(res, 404, { error: 'No device draft with that id on this node.' }), true;
      try {
        json(res, 200, action === 'send' ? await sendDraft(id!) : await dropDraft(id!));
      } catch (err) {
        json(res, 409, { error: (err as Error).message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/run') {
      const body = (await readJson(req)) as NodeRunRequest;
      const device = body.job === 'device';
      if (!body.task || !KINDS.includes(body.kind) || (!device && !(await hasCommit(repo, String(body.base ?? ''))))) {
        json(res, 400, { error: 'Need task, kind and a base commit this node has (send a bundle first).' });
        return true;
      }
      res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
      const line = (l: NodeStreamLine) => { if (!res.writableEnded) res.write(JSON.stringify(l) + '\n'); };
      const ac = new AbortController();
      res.on('close', () => { if (!res.writableEnded) ac.abort(); });
      // Questions from the node's agent travel back up this stream to the Ellery that asked for the run,
      // whose manager (or person) answers through POST /api/node/answer. Works behind any router.
      const ask = await startAskServer((question) => new Promise<string>((resolve) => {
        const id = randomBytes(6).toString('hex');
        const timer = setTimeout(() => { answers.delete(id); resolve('No answer came back. Make the most conservative reasonable choice and say so in your handoff.'); }, 20 * 60_000);
        answers.set(id, (a) => { clearTimeout(timer); answers.delete(id); resolve(a); });
        line({ type: 'ask', id, question });
      }));
      try {
        const config = { ...(await loadConfig(repo)), verify: body.verify, worktrees: true };
        let available = await availableHarnesses(repo);
        const dev = device ? await loadDevice() : undefined;
        // A device part needs an agent that takes MCP servers (the device server); this device's computer-use agent first.
        if (device) available = new Set(MCP_AGENTS([...available]));
        const wanted = body.harness ?? (dev?.computerUseAgent as HarnessId | undefined);
        const profile = await routeOrForge(body.kind, body.task, available, config, wanted && available.has(wanted) ? { harness: wanted } : undefined);
        if (body.readOnly && !device) profile.readOnly = true;
        if (device) profile.readOnly = false; // it works in a scratch folder; changes on screen are drafts
        const tools = device ? [deviceSpec(nodeName(config), dev!, { draftsDir: draftsDir(), planId: body.planId, subtaskId: body.subtaskId, title: body.title, files: body.files })] : undefined;
        const run = await executeRun({
          repo, task: body.task, files: body.files, kind: body.kind, profile, config, mcp: ask.spec('remote'), skills: body.skills, title: body.title,
          ...(device ? { job: 'task' as const, tools, planId: body.planId, subtaskId: body.subtaskId } : { after: [body.base] }),
          signal: ac.signal,
          onStart: (id) => line({ type: 'started', id }),
          onEvent: (event) => line({ type: 'event', event }),
        });
        const hasBundle = Boolean(run.branch && run.status === 'passed' && run.diff && run.diff.files > 0);
        if (hasBundle) bundles.set(run.id, body.base);
        if (!hasBundle && run.branch) await decide(repo, run.id, false).catch(() => undefined); // nothing to collect: clean up now
        line({ type: 'done', run, bundle: hasBundle });
      } catch (err) {
        line({ type: 'error', text: (err as Error).message });
      } finally {
        await ask.close();
        res.end();
      }
      return true;
    }

    const m = path.match(/^\/runs\/([\w-]+)\/bundle$/);
    if (req.method === 'GET' && m) {
      const run = await store.get(m[1]!);
      const base = run ? bundles.get(run.id) : undefined;
      if (!run?.branch || !base) return json(res, 404, { error: 'No result to collect for that run.' }), true;
      const dir = await mkdtemp(join(tmpdir(), 'kaizen-out-'));
      const file = join(dir, 'out.bundle');
      await bundleCommit(repo, await revParse(repo, run.branch), file, base); // only the new commits
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String((await stat(file)).size) });
      await new Promise<void>((ok) => createReadStream(file).pipe(res).on('finish', () => ok()).on('close', () => ok()));
      await rm(dir, { recursive: true, force: true });
      // Collected: the node keeps nothing. The requesting Ellery owns the result from here.
      bundles.delete(run.id);
      await decide(repo, run.id, false).catch(() => undefined);
      return true;
    }

    json(res, 404, { error: 'not found' });
    return true;
  };
}

/** A fresh workspace for a dedicated node (a VPS that serves parts for any project). */
export async function ensureWorkspace(dir: string): Promise<void> {
  if (existsSync(join(dir, '.git'))) return;
  await mkdir(dir, { recursive: true });
  const { capture } = await import('../core/exec.js');
  await capture('git', ['init', '-q'], { cwd: dir });
  await capture('git', ['-c', 'user.name=Ellery', '-c', 'user.email=kaizen@localhost', 'commit', '-q', '--allow-empty', '-m', 'kaizen node workspace'], { cwd: dir });
}
