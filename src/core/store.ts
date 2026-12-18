import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { kaizenDir } from './config.js';
import type { KaizenEvent, RunRecord } from './types.js';

/**
 * Event-sourced run store: an append-only events.jsonl per run plus a run.json
 * projection. Plain files so any tool (or a phone) can read them.
 */
export class RunStore {
  constructor(private readonly repo: string) {}

  get root(): string {
    return join(kaizenDir(this.repo), 'runs');
  }

  static newId(): string {
    const d = new Date();
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    return `${stamp}-${randomBytes(2).toString('hex')}`;
  }

  async save(run: RunRecord): Promise<void> {
    const dir = join(this.root, run.id);
    await mkdir(dir, { recursive: true });
    const tmp = join(dir, 'run.json.tmp');
    await writeFile(tmp, JSON.stringify(run, null, 2));
    await rename(tmp, join(dir, 'run.json')); // atomic: readers never see half a file
  }

  async append(runId: string, event: KaizenEvent): Promise<void> {
    const dir = join(this.root, runId);
    await mkdir(dir, { recursive: true });
    await appendFile(join(dir, 'events.jsonl'), JSON.stringify(event) + '\n');
  }

  async get(runId: string): Promise<RunRecord | undefined> {
    const file = join(this.root, runId, 'run.json');
    if (!existsSync(file)) return undefined;
    return JSON.parse(await readFile(file, 'utf8')) as RunRecord;
  }

  async events(runId: string): Promise<KaizenEvent[]> {
    const file = join(this.root, runId, 'events.jsonl');
    if (!existsSync(file)) return [];
    return (await readFile(file, 'utf8'))
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as KaizenEvent);
  }

  /** Newest first. */
  async list(limit = 20): Promise<RunRecord[]> {
    if (!existsSync(this.root)) return [];
    const ids = (await readdir(this.root)).sort().reverse().slice(0, limit * 2);
    const runs = (await Promise.all(ids.map((id) => this.get(id)))).filter((r): r is RunRecord => Boolean(r));
    // Start time decides order; ids only break ties.
    return runs.sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id)).slice(0, limit);
  }
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}
