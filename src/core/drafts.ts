import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { connectorEnv, loadConnectors, type Connectors } from './connectors.js';
import { kaizenHome } from './ledger.js';
import { McpClient, resultText } from './mcpclient.js';

/**
 * Drafts: outbound actions an agent asked for (send, post, delete, click…) that the gate held back.
 * Nothing in a draft has happened. Sending one makes exactly the recorded call, once.
 */
export type DraftStatus = 'pending' | 'sent' | 'dropped' | 'failed';

export interface Draft {
  id: string;
  at: number;
  connector: string;
  tool: string;
  args: Record<string, unknown>;
  /** One line for people: what will happen if this is sent. */
  summary: string;
  planId?: string;
  subtaskId?: string;
  /** The part's title, for lists. */
  title?: string;
  /** Set by the hub on drafts held on a linked node: which node to approve it on. */
  node?: string;
  status: DraftStatus;
  /** What the connector answered when it was sent, or why it failed. */
  result?: string;
  doneAt?: number;
}

export function draftsDir(): string {
  return join(kaizenHome(), 'drafts');
}

const DRAFT_ID = /^d-[a-z0-9]{6,16}$/;

export async function saveDraft(d: Omit<Draft, 'id' | 'at' | 'status'> & Partial<Pick<Draft, 'id' | 'at' | 'status'>>, dir = draftsDir()): Promise<Draft> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700).catch(() => undefined);
  const draft: Draft = { ...d, id: d.id ?? `d-${randomBytes(5).toString('hex')}`, at: d.at ?? Date.now(), status: d.status ?? 'pending' };
  const file = join(dir, `${draft.id}.json`);
  await writeFile(file + '.tmp', JSON.stringify(draft, null, 2), { mode: 0o600 });
  await rename(file + '.tmp', file);
  return draft;
}

export async function getDraft(id: string, dir = draftsDir()): Promise<Draft | undefined> {
  if (!DRAFT_ID.test(id)) return undefined;
  const file = join(dir, `${id}.json`);
  return existsSync(file) ? (JSON.parse(await readFile(file, 'utf8')) as Draft) : undefined;
}

/** Newest first. `status` filters; `planId` narrows to one plan. */
export async function listDrafts(opts: { status?: DraftStatus; planId?: string; dir?: string } = {}): Promise<Draft[]> {
  const dir = opts.dir ?? draftsDir();
  if (!existsSync(dir)) return [];
  const out: Draft[] = [];
  for (const name of await readdir(dir)) {
    if (!name.endsWith('.json')) continue;
    try {
      const d = JSON.parse(await readFile(join(dir, name), 'utf8')) as Draft;
      if ((!opts.status || d.status === opts.status) && (!opts.planId || d.planId === opts.planId)) out.push(d);
    } catch {
      // a half-written file; skip it
    }
  }
  return out.sort((a, b) => b.at - a.at);
}

export async function dropDraft(id: string, dir = draftsDir()): Promise<Draft> {
  const d = await pendingDraft(id, dir);
  return saveDraft({ ...d, status: 'dropped', doneAt: Date.now() }, dir);
}

/**
 * Make exactly the recorded call. The draft is marked before the call so a crash cannot send it
 * twice: a draft left "sending" shows as failed with that reason.
 */
export async function sendDraft(id: string, opts: { dir?: string; connectors?: Connectors } = {}): Promise<Draft> {
  const dir = opts.dir ?? draftsDir();
  const d = await pendingDraft(id, dir);
  if (d.connector === 'device') return sendDeviceDraft(d, dir);
  const connectors = opts.connectors ?? (await loadConnectors());
  const c = connectors[d.connector];
  if (!c) return saveDraft({ ...d, status: 'failed', result: `No connector named ${d.connector} any more.`, doneAt: Date.now() }, dir);
  await saveDraft({ ...d, status: 'failed', result: 'Noctis stopped while sending; check the connector before trying again.' }, dir);
  const client = new McpClient({ command: c.command, args: c.args, env: connectorEnv(c) });
  try {
    await client.initialize();
    const r = await client.callTool(d.tool, d.args);
    const text = resultText(r).slice(0, 4000);
    return saveDraft({ ...d, status: r?.isError ? 'failed' : 'sent', result: text || (r?.isError ? 'the connector reported an error' : 'done'), doneAt: Date.now() }, dir);
  } catch (err) {
    return saveDraft({ ...d, status: 'failed', result: (err as Error).message.slice(0, 500), doneAt: Date.now() }, dir);
  } finally {
    client.close();
  }
}

/** A device action (open, type, click…) the person approved: done now, on this machine. */
async function sendDeviceDraft(d: Draft, dir: string): Promise<Draft> {
  await saveDraft({ ...d, status: 'failed', result: 'Noctis stopped while doing this; check the screen before trying again.' }, dir);
  try {
    const [{ performDeviceAction }, { loadDevice }] = await Promise.all([import('../daemon/device.js'), import('../node/abilities.js')]);
    const r = await performDeviceAction(d.tool, d.args, { powershell: (await loadDevice()).powershell });
    const text = r.content.map((c) => (c.type === 'text' ? c.text : '[image]')).join('\n').slice(0, 4000);
    return saveDraft({ ...d, status: r.isError ? 'failed' : 'sent', result: text || 'done', doneAt: Date.now() }, dir);
  } catch (err) {
    return saveDraft({ ...d, status: 'failed', result: (err as Error).message.slice(0, 500), doneAt: Date.now() }, dir);
  }
}

async function pendingDraft(id: string, dir: string): Promise<Draft> {
  const d = await getDraft(id, dir);
  if (!d) throw new Error(`No draft ${id}. See "noctis drafts".`);
  if (d.status !== 'pending') throw new Error(`Draft ${id} was already ${d.status}.`);
  return d;
}

/** "gmail · send_email — to: ana@x.com · subject: Friday". Short, from the arguments people read first. */
export function summarizeCall(connector: string, tool: string, args: Record<string, unknown>): string {
  const keys = ['to', 'recipient', 'recipients', 'channel', 'subject', 'title', 'name', 'path', 'url', 'text', 'body', 'message', 'content'];
  const picked = keys.filter((k) => args[k] !== undefined && args[k] !== '').slice(0, 3);
  const show = (v: unknown) => {
    const s = typeof v === 'string' ? v : JSON.stringify(v);
    return s.replace(/\s+/g, ' ').slice(0, 80) + (s.length > 80 ? '…' : '');
  };
  const parts = (picked.length ? picked : Object.keys(args).slice(0, 2)).map((k) => `${k}: ${show(args[k])}`);
  return `${connector} · ${tool}${parts.length ? ` — ${parts.join(' · ')}` : ''}`;
}
