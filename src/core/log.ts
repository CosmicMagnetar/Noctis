import { existsSync } from 'node:fs';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { kaizenDir } from './config.js';
import { redactSecrets } from './doctor.js';

/**
 * Every manager decision and how it turned out, one JSON line each, in .kaizen/manager-log.jsonl.
 * It stays on this machine and out of git. It is the training set for Lloyd, Noctis's own manager
 * model: the strong model's decisions are the targets, and whether the plan's parts passed says
 * which decisions were good. Set "manager": { "log": false } in .kaizen/config.json to turn it off.
 */
export type LogEntry =
  | { kind: 'decide'; prompt: string; system: string; raw: string; action: string; model: string; planId?: string }
  | { kind: 'agent-answer'; question: string; raw: string; escalated: boolean; model: string; planId: string }
  | { kind: 'recover'; failure: string; raw: string; action: string; model: string; planId: string }
  | { kind: 'outcome'; planId: string; parts: Array<{ id: string; harness?: string; status: string; attempts: number }>; costUsd?: number }
  /**
   * One finished part: what it was, who could have done it, who did, and how each try went. This is
   * the row a router learns from: features, the choice, the alternatives and the measured result.
   */
  | {
      kind: 'part';
      planId: string;
      partId: string;
      /** The part's title, so Kai can be shown how similar past work went. */
      title?: string;
      features: PartFeatures;
      /** Agents that could take it when the plan started, with their fuel state. */
      candidates: Array<{ harness: string; fuel?: string }>;
      /** Who picked the first agent: the manager by name, the rule router, or the learning router. */
      chosenBy: 'manager' | 'router' | 'learner';
      tries: Array<{ harness?: string; status: string; limit?: boolean; costUsd?: number; tokens?: number; verified?: boolean; ms?: number }>;
      status: string;
      /**
       * When the learning router ordered the first try: every candidate it scored with its estimate and
       * its probability of going first, and the chosen agent's probability (for off-policy evaluation).
       */
      learned?: { chosen: string; p: number; epsilon: number; explored: boolean; rows: number; scored: Array<{ harness: string; n: number; mean: number; sd: number; p: number }> };
    }
  /** The person kept or dropped a plan or a run: the strongest label of whether the work was good. */
  | { kind: 'verdict'; planId?: string; runId?: string; keep: boolean; parts?: Array<{ id: string; harness?: string; taken: boolean }>; harness?: string; taskKind?: string; status?: string };

export interface PartFeatures {
  taskKind: string;
  promptChars: number;
  files: number;
  dependsOn: number;
  skills: number;
  node: boolean;
  combine: boolean;
}

export function logFile(repo: string): string {
  return join(kaizenDir(repo), 'manager-log.jsonl');
}

/** Make sure scratch paths under .kaizen/ never end up in git. The ignore file hides itself too. */
export async function ignoreInKaizen(repo: string, ...entries: string[]): Promise<void> {
  const dir = kaizenDir(repo);
  await mkdir(dir, { recursive: true });
  const file = join(dir, '.gitignore');
  const have = existsSync(file) ? await readFile(file, 'utf8') : '';
  const lines = have.split('\n');
  const missing = ['.gitignore', ...entries].filter((e) => !lines.includes(e));
  if (!missing.length) return;
  await writeFile(file, `${have}${have && !have.endsWith('\n') ? '\n' : ''}${missing.join('\n')}\n`);
}

/** Credentials and emails never reach the log, whatever the person or an agent pasted. */
export function scrubEntry(entry: LogEntry): LogEntry {
  return JSON.parse(JSON.stringify(entry), (_k, v) => (typeof v === 'string' ? redactSecrets(v) : v)) as LogEntry;
}

export async function logManager(repo: string | undefined, entry: LogEntry, enabled = true): Promise<void> {
  if (!repo || !enabled) return;
  try {
    await ignoreInKaizen(repo, 'manager-log.jsonl');
    await appendFile(logFile(repo), JSON.stringify({ t: new Date().toISOString(), ...scrubEntry(entry) }) + '\n');
  } catch {
    // logging must never break a turn
  }
}
