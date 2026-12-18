import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { KaizenConfig } from '../core/config.js';
import { bundleCommit, commitAll, createWorktree, currentBranch, diffStat, fetchBundle } from '../core/git.js';
import { capture } from '../core/exec.js';
import { RunStore } from '../core/store.js';
import type { HarnessId, KaizenEvent, RunRecord, TaskKind } from '../core/types.js';
import { runVerify } from '../core/verify.js';
import type { Draft, DraftStatus } from '../core/drafts.js';
import { summarizeAbilities } from './abilities.js';
import type { Beacon } from './discover.js';
import { forwardTo, pairWith, type Tunnel } from './tunnel.js';
import { NODE_NAME, type LinkedNode, type NodeDraft, type NodeInfo, type NodeStreamLine } from './protocol.js';

/** Where linked nodes live: per person, not per repo, and never committed. */
export function kaizenHome(): string {
  return process.env.KAIZEN_HOME ?? join(homedir(), '.kaizen');
}
const registry = () => join(kaizenHome(), 'nodes.json');

/** Nodes ready to call: paired ones get their loopback door opened. */
export async function listNodes(): Promise<LinkedNode[]> {
  return Promise.all((await storedNodes()).map(async (n) => {
    if (!n.tunnel) return n;
    const f = await forwardTo(n.tunnel, (t) => moveNode(n.name, t));
    return { ...n, url: f.url, token: f.token, tunnel: f.tunnel };
  }));
}

/** Remember a paired machine's new address. */
async function moveNode(name: string, t: Tunnel): Promise<void> {
  await saveNodes((await storedNodes()).map((n) => (n.name === name ? { ...n, tunnel: { ...t } } : n)));
}

/** Pair with a machine that is showing a code (found by discovery, or given by address), and link it. */
export async function pairNode(name: string, beacon: Pick<Beacon, 'id' | 'host' | 'port'>, code: string): Promise<NodeInfo> {
  if (!NODE_NAME.test(name)) throw new Error('Name a machine with lowercase letters, digits and dashes, e.g. "windows-pc".');
  const tunnel = await pairWith(beacon, code);
  await saveNodes([...(await storedNodes()).filter((n) => n.name !== name && n.tunnel?.device !== beacon.id), { name, url: 'paired', token: '', tunnel }]);
  infoCache.delete(name);
  const node = (await listNodes()).find((n) => n.name === name)!;
  return call<NodeInfo>(node, '/api/node/info');
}

/** A chat model on a linked machine (its Ollama), for a hub that has none of its own. */
export async function nodeChatModel(prefer: string[]): Promise<{ node: LinkedNode; model: string } | undefined> {
  for (const n of await listNodes()) {
    const r = await call<{ models: string[] }>(n, '/api/node/llm', { timeoutMs: 2500 }).catch(() => undefined);
    const model = prefer.find((m) => r?.models.includes(m));
    if (model) return { node: n, model };
  }
  return undefined;
}

async function storedNodes(): Promise<LinkedNode[]> {
  if (!existsSync(registry())) return [];
  try {
    return ((JSON.parse(await readFile(registry(), 'utf8')) as { nodes?: LinkedNode[] }).nodes ?? []).filter((n) => NODE_NAME.test(n.name));
  } catch {
    return [];
  }
}

async function saveNodes(nodes: LinkedNode[]): Promise<void> {
  await mkdir(kaizenHome(), { recursive: true });
  await writeFile(registry(), JSON.stringify({ nodes }, null, 2), { mode: 0o600 });
  await chmod(registry(), 0o600); // also when the file already existed
}

const headers = (n: LinkedNode, extra: Record<string, string> = {}) => ({ authorization: `Bearer ${n.token}`, ...extra });

async function call<T>(n: LinkedNode, path: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
  const res = await fetch(`${n.url.replace(/\/$/, '')}${path}`, { ...init, headers: { ...headers(n), ...(init.headers as Record<string, string>) }, signal: init.signal ?? AbortSignal.timeout(init.timeoutMs ?? 15_000) });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(`${n.name}: ${body.error ?? res.statusText} (${res.status})`);
  return body;
}

export function validNodeUrl(url: string): boolean {
  try {
    const u = new URL(url);
    // Tokens cross the network: plain http only to this machine or a private tunnel address.
    const local = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|100\.\d+\.\d+\.\d+|([\w-]+\.)+ts\.net)$/.test(u.hostname);
    return u.protocol === 'https:' || (u.protocol === 'http:' && local);
  } catch {
    return false;
  }
}

/** Check the node answers with this token, then remember it. Returns what the node can do. */
export async function linkNode(name: string, url: string, token: string): Promise<NodeInfo> {
  if (!NODE_NAME.test(name)) throw new Error('Name a node with lowercase letters, digits and dashes, e.g. "vps" or "windows-pc".');
  if (!validNodeUrl(url)) throw new Error('Use an https:// address (or http:// to localhost or a Tailscale address), so the token is never sent in the clear.');
  const node = { name, url: url.replace(/\/$/, ''), token: token.trim() };
  const info = await call<NodeInfo>(node, '/api/node/info');
  await saveNodes([...(await storedNodes()).filter((n) => n.name !== name), node]);
  return info;
}

export async function unlinkNode(name: string): Promise<boolean> {
  const all = await storedNodes();
  const left = all.filter((n) => n.name !== name);
  if (left.length === all.length) return false;
  await saveNodes(left);
  return true;
}

let infoCache = new Map<string, { at: number; value: NodeInfo | undefined }>();

/** What a node can do right now, cached for a minute; undefined when it does not answer. */
export async function nodeInfo(n: LinkedNode): Promise<NodeInfo | undefined> {
  const hit = infoCache.get(n.name);
  if (hit && Date.now() - hit.at < 60_000) return hit.value;
  const value = await call<NodeInfo>(n, '/api/node/info', { timeoutMs: 4000 }).catch(() => undefined);
  infoCache.set(n.name, { at: Date.now(), value });
  return value;
}

export function clearNodeCache(): void {
  infoCache = new Map();
}

/** The block the manager reads: one entry per reachable node. */
export async function nodesSummary(nodes: LinkedNode[]): Promise<{ names: string[]; text: string }> {
  const infos = await Promise.all(nodes.map(async (n) => ({ n, info: await nodeInfo(n) })));
  const up = infos.filter((x) => x.info);
  return {
    names: up.map((x) => x.n.name),
    text: up.map(({ n, info }) => {
      const lines = [...info!.capabilities.split('\n'), ...(info!.abilities ? summarizeAbilities(info!.abilities).split('\n') : [])];
      return `- node "${n.name}" (${info!.platform}, agents: ${info!.harnesses.join(', ') || 'none'}):\n${lines.map((l) => `    ${l}`).join('\n')}`;
    }).join('\n'),
  };
}

/** Device drafts waiting on each linked node, tagged with the node. Nodes that do not answer are skipped. */
export async function nodeDrafts(nodes: LinkedNode[], status: DraftStatus | undefined = 'pending'): Promise<NodeDraft[]> {
  const lists = await Promise.all(nodes.map((n) => call<Draft[]>(n, `/api/node/drafts${status ? '' : '?all=1'}`, { timeoutMs: 4000 }).then((ds) => (Array.isArray(ds) ? ds : []).filter((d) => !status || d.status === status).map((d) => ({ ...d, node: n.name })), () => [])));
  return lists.flat();
}

/** This machine's drafts and every node's, newest first. A node's own copy wins when both have it (one home). */
export async function allDrafts(local: Draft[], status: DraftStatus | undefined = 'pending', nodes?: LinkedNode[]): Promise<Draft[]> {
  const remote = await nodeDrafts(nodes ?? (await listNodes()), status);
  const ids = new Set(remote.map((d) => d.id));
  return [...local.filter((d) => !ids.has(d.id)), ...remote].sort((a, b) => b.at - a.at);
}

/** Approve or drop a draft held on a node: the node makes the recorded call itself, on its own screen. */
export async function decideNodeDraft(name: string, id: string, send: boolean): Promise<NodeDraft> {
  const n = (await listNodes()).find((x) => x.name === name);
  if (!n) throw new Error(`No linked node named ${name}.`);
  const d = await call<Draft>(n, `/api/node/drafts/${encodeURIComponent(id)}/${send ? 'send' : 'drop'}`, { method: 'POST', timeoutMs: 120_000 });
  return { ...d, node: n.name };
}

export interface RemotePart {
  node: LinkedNode;
  repo: string;
  /** Local commit the part starts from. */
  base: string;
  task: string;
  kind: TaskKind;
  title: string;
  harness?: HarnessId;
  readOnly?: boolean;
  skills?: string[];
  config: KaizenConfig;
  onEvent?: (e: KaizenEvent) => void;
  /** The node's agent asked something: answer it (the manager, or the person through it). */
  ask: (question: string) => Promise<string>;
  onStart?: (id: string) => void;
  signal?: AbortSignal;
  planId?: string;
  subtaskId?: string;
  /** "device": the node's own apps and desktop. No code goes over; changes there wait as drafts on the node. */
  job?: 'device';
  files?: string[];
}

/**
 * Run one part on a node and bring the result home as a normal local run: its branch is imported
 * from the node's bundle and verified here with this repo's own command, so /keep and /drop work
 * exactly as for local parts. Nothing the node says about its tests is trusted.
 */
export async function runOnNode(p: RemotePart): Promise<RunRecord> {
  const { node } = p;
  const dir = await mkdtemp(join(tmpdir(), 'kaizen-node-'));
  const store = new RunStore(p.repo);
  const id = RunStore.newId();
  const events: Promise<void>[] = [];
  const emit = (e: KaizenEvent) => {
    p.onEvent?.(e);
    events.push(store.append(id, e));
  };
  const run: RunRecord = {
    id, task: p.task, kind: p.kind, profile: { harness: p.harness ?? 'claude', readOnly: p.readOnly }, repo: p.repo, cwd: p.repo,
    baseBranch: await currentBranch(p.repo), startedAt: new Date().toISOString(), status: 'running', node: node.name, title: p.title,
    ...(p.planId ? { planId: p.planId, subtaskId: p.subtaskId } : {}),
  };
  await store.save(run);
  p.onStart?.(id);
  try {
    emit({ t: Date.now(), kind: 'state', state: 'calling', text: `sending to node ${node.name}` });
    // Send the starting commit only if the node does not have it yet. Device parts need no code.
    const { has } = p.job === 'device' ? { has: true } : await call<{ has: boolean }>(node, `/api/node/has?commit=${p.base}`);
    if (!has) {
      const file = join(dir, 'base.bundle');
      await bundleCommit(p.repo, p.base, file);
      await call(node, '/api/node/bundle', { method: 'PUT', body: await readFile(file), headers: { 'content-type': 'application/octet-stream' }, timeoutMs: 600_000 });
    }

    const res = await fetch(`${node.url}/api/node/run`, {
      method: 'POST',
      headers: headers(node, { 'content-type': 'application/json' }),
      body: JSON.stringify({
        task: p.task, kind: p.kind, base: p.base, harness: p.harness, readOnly: p.readOnly, verify: p.config.verify, skills: p.skills, title: p.title,
        files: p.files,
        ...(p.job === 'device' ? { job: 'device', planId: p.planId, subtaskId: p.subtaskId, verify: undefined } : {}),
      }),
      signal: p.signal,
    });
    if (!res.ok || !res.body) throw new Error(`${node.name}: ${((await res.json().catch(() => ({}))) as { error?: string }).error ?? res.statusText}`);
    let remote: RunRecord | undefined;
    let bundle = false;
    const decoder = new TextDecoder();
    let buf = '';
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buf += decoder.decode(chunk, { stream: true });
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const lineText = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (!lineText.trim()) continue;
        const l = JSON.parse(lineText) as NodeStreamLine;
        if (l.type === 'event') emit({ ...l.event, text: l.event.text ? `[${node.name}] ${l.event.text}` : l.event.text });
        else if (l.type === 'ask') {
          void p.ask(l.question).then((text) => call(node, '/api/node/answer', { method: 'POST', body: JSON.stringify({ id: l.id, text }), headers: { 'content-type': 'application/json' } })).catch(() => undefined);
        } else if (l.type === 'done') {
          remote = l.run;
          bundle = l.bundle;
        } else if (l.type === 'error') throw new Error(`${node.name}: ${l.text}`);
      }
    }
    if (!remote) throw new Error(`${node.name} closed the connection before the part finished.`);
    run.profile = { ...remote.profile };
    run.usage = remote.usage;
    run.summary = remote.summary;
    run.harnessExit = remote.harnessExit;

    if (remote.status !== 'passed') {
      run.status = remote.status === 'failed' ? 'failed' : 'error';
      run.verify = remote.verify;
    } else if (!bundle) {
      // Read-only work (a review, research) or no change: the handoff is the result.
      run.status = 'passed';
    } else {
      const res2 = await fetch(`${node.url}/api/node/runs/${remote.id}/bundle`, { headers: headers(node), signal: p.signal });
      if (!res2.ok) throw new Error(`${node.name}: could not collect the result (${res2.status})`);
      const file = join(dir, 'result.bundle');
      await writeFile(file, Buffer.from(await res2.arrayBuffer()));
      const head = await fetchBundle(p.repo, file, `kaizen-remote/${id}`);
      const wt = await createWorktree(p.repo, id, head);
      run.cwd = wt.path;
      run.branch = wt.branch;
      run.diff = await diffStat(p.repo, p.base, wt.branch);
      await commitAll(wt.path, 'kaizen: remote changes');
      if (p.config.verify) {
        emit({ t: Date.now(), kind: 'state', state: 'focused', text: `verifying ${node.name}'s work here: ${p.config.verify}` });
        run.verify = await runVerify(p.config.verify, wt.path);
        emit({ t: Date.now(), kind: 'verify', state: run.verify.passed ? 'proud' : 'sad', text: run.verify.passed ? 'verify passed here' : `verify failed here (exit ${run.verify.exitCode})` });
      }
      run.status = run.verify && !run.verify.passed ? 'failed' : 'passed';
    }
  } catch (err) {
    run.status = 'error';
    emit({ t: Date.now(), kind: 'error', state: 'sad', text: (err as Error).message });
  } finally {
    await rm(dir, { recursive: true, force: true });
    // The imported branch keeps the commits; the temporary refs can go.
    const refs = (await capture('git', ['for-each-ref', '--format=%(refname)', `refs/kaizen-remote/${id}`], { cwd: p.repo })).stdout.split('\n').filter(Boolean);
    for (const r of refs) await capture('git', ['update-ref', '-d', r], { cwd: p.repo });
  }
  await Promise.all(events);
  run.endedAt = new Date().toISOString();
  await store.save(run);
  return run;
}

