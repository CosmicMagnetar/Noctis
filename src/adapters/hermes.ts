import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { streamLines } from '../core/exec.js';
import { detectLimit } from '../core/limits.js';
import type { Usage } from '../core/types.js';
import { briefFor, now, type Adapter, type AdapterResult, type RunOptions } from './types.js';

/**
 * Hermes Agent one-shot mode: `hermes -z <prompt>` prints the final answer as plain text.
 * It exits 0 even when the provider fails (for example a retired model), so success comes
 * from the JSON written by --usage-file, not from the exit code.
 */
export function buildHermesArgs(opts: Pick<RunOptions, 'prompt' | 'profile' | 'verifyCommand' | 'skills'>, usageFile: string): string[] {
  const args = ['-z', `${briefFor({ ...opts, tools: undefined }, false)}\n\nTask: ${opts.prompt}`, '--usage-file', usageFile];
  if (opts.profile.model) args.push('-m', opts.profile.model);
  if (opts.skills?.length) args.push('--skills', opts.skills.join(','));
  // Headless: there is no one to approve commands. Read-only runs stay in safe mode instead.
  args.push(opts.profile.readOnly ? '--safe-mode' : '--yolo');
  return args;
}

export interface HermesUsage {
  failed?: boolean;
  completed?: boolean;
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_tokens?: number | null;
  estimated_cost_usd?: number | null;
}

export function hermesUsage(u: HermesUsage): Usage {
  return {
    inputTokens: u.input_tokens ?? undefined,
    outputTokens: u.output_tokens ?? undefined,
    cachedTokens: u.cache_read_tokens ?? undefined,
    costUsd: u.estimated_cost_usd ?? undefined,
  };
}

export const hermesAdapter: Adapter = {
  id: 'hermes',
  name: 'Hermes Agent',
  bin: 'hermes',
  configDir: join(homedir(), '.hermes'),
  runnable: true,
  ignores: ['effort', 'connectors'],
  async run(opts: RunOptions): Promise<AdapterResult> {
    const dir = await mkdtemp(join(tmpdir(), 'kaizen-hermes-'));
    const usageFile = join(dir, 'usage.json');
    const out: string[] = [];
    try {
      const exitCode = await streamLines(this.bin, buildHermesArgs(opts, usageFile), {
        cwd: opts.cwd,
        signal: opts.signal,
        onLine: (line) => {
          out.push(line);
          opts.onEvent({ t: now(), kind: 'log', state: 'thinking', text: line.slice(0, 160) });
        },
        onStderr: (line) => opts.onEvent({ t: now(), kind: 'log', text: line.slice(0, 200) }),
      });
      const u: HermesUsage = existsSync(usageFile) ? JSON.parse(await readFile(usageFile, 'utf8')) : {};
      const text = out.join('\n').trim();
      // "HTTP 410: …", or after its own retries "API call failed after 3 retries: HTTP 429: …".
      const failed = u.failed === true || /^(?:API call failed[^\n]*?: )?HTTP \d{3}:/.test(text);
      const usage = hermesUsage(u);
      opts.onEvent({ t: now(), kind: 'usage', usage });
      opts.onEvent({ t: now(), kind: failed ? 'error' : 'result', state: failed ? 'sad' : 'happy', text: failed ? `stopped: ${text.split('\n')[0]!.slice(0, 160)}` : 'agent finished' });
      const limitHit = failed ? detectLimit(text) : undefined;
      return { exitCode, usage, summary: failed ? undefined : text, failed, ...(limitHit ? { limitHit } : {}) };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
};
