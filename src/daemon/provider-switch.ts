import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { kaizenHome } from '../core/ledger.js';
import { providerId, type ApproveProviderSwitch, type ProviderTarget } from '../core/provider-switch.js';

export const SWITCH_DECISIONS = ['allow-once', 'deny-once', 'always-allow', 'always-deny', 'allow-and-auto'] as const;
type Decision = typeof SWITCH_DECISIONS[number];
type Mode = 'ask' | 'auto';
type Settings = { mode: Mode; rules: Record<string, boolean> };
type Request = { id: string; from: ProviderTarget; to: ProviderTarget };
type Pending = { request: Request; listeners: Set<(yes: boolean) => void> };

export class ProviderSwitches {
  readonly #file: string;
  readonly #dir: string;
  readonly #pending = new Map<string, Pending>();
  #writes: Promise<void> = Promise.resolve();

  constructor(repo: string, readonly onRequestsChanged?: () => void) {
    this.#dir = join(kaizenHome(), 'provider-switches');
    const key = createHash('sha256').update(repo).digest('hex');
    this.#file = join(this.#dir, `${key}.json`);
  }

  async settings(): Promise<Settings> {
    try {
      const saved = JSON.parse(await readFile(this.#file, 'utf8')) as Partial<Settings>;
      return { mode: saved.mode === 'auto' ? 'auto' : 'ask', rules: saved.rules ?? {} };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      return { mode: 'ask', rules: {} };
    }
  }

  #save(change: (settings: Settings) => void): Promise<void> {
    const next = this.#writes.then(async () => {
      const settings = await this.settings();
      change(settings);
      await mkdir(this.#dir, { recursive: true });
      const temp = `${this.#file}.${randomUUID()}.tmp`;
      await writeFile(temp, JSON.stringify(settings, null, 2) + '\n', { mode: 0o600 });
      await rename(temp, this.#file);
    });
    this.#writes = next.catch(() => undefined);
    return next;
  }

  setMode(mode: Mode): Promise<void> {
    return this.#save((settings) => { settings.mode = mode; });
  }

  clearRules(): Promise<void> {
    return this.#save((settings) => { settings.rules = {}; });
  }

  requests(): Request[] {
    return [...this.#pending.values()].map(({ request }) => request);
  }

  approve: ApproveProviderSwitch = async ({ from, to, signal }) => {
    const direction = `${providerId(from)} → ${providerId(to)}`;
    const settings = await this.settings();
    if (signal?.aborted) return false;
    if (providerId(from) === providerId(to)) return true;
    const saved = settings.rules[direction];
    if (typeof saved === 'boolean') return saved;
    if (settings.mode === 'auto') return true;

    const pending = this.#pending.get(direction) ?? {
      request: { id: randomUUID(), from, to },
      listeners: new Set<(yes: boolean) => void>(),
    };
    this.#pending.set(direction, pending);
    return new Promise<boolean>((resolve) => {
      const done = (yes: boolean) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        pending.listeners.delete(done);
        if (!pending.listeners.size && this.#pending.get(direction) === pending) {
          this.#pending.delete(direction);
          this.onRequestsChanged?.();
        }
        resolve(yes);
      };
      const abort = () => done(false);
      const timer = setTimeout(abort, 5 * 60_000);
      pending.listeners.add(done);
      signal?.addEventListener('abort', abort, { once: true });
      if (pending.listeners.size === 1) this.onRequestsChanged?.();
    });
  };

  async answer(id: string, decision: Decision): Promise<boolean> {
    const entry = [...this.#pending].find(([, pending]) => pending.request.id === id);
    if (!entry) return false;
    const [direction, pending] = entry;
    const allowed = decision === 'allow-once' || decision === 'always-allow' || decision === 'allow-and-auto';
    this.#pending.delete(direction);
    this.onRequestsChanged?.();
    try {
      if (decision === 'allow-and-auto') await this.setMode('auto');
      if (decision.startsWith('always-')) await this.#save((settings) => { settings.rules[direction] = allowed; });
    } catch (err) {
      for (const resolve of pending.listeners) resolve(false);
      throw err;
    }
    for (const resolve of pending.listeners) resolve(allowed);
    return true;
  }
}
