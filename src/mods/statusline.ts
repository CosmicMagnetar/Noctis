import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { kaizenHome } from '../core/ledger.js';

/**
 * Claude Code gives its 5-hour and weekly percentages only to the status line command. Ellery's
 * status line saves that payload to ~/.kaizen/claude-statusline.json for the fuel ledger, then
 * shows the person's previous status line (if any) unchanged, so installing it loses nothing.
 * Changing ~/.claude/settings.json is the person's call: the CLI asks first, and this module backs
 * the file up and remembers the old statusLine so `off` puts it back.
 */
export const prevFile = () => join(kaizenHome(), 'claude-statusline-prev.json');

export interface StatuslinePlan {
  settings: string;
  current?: unknown;
  next: { type: 'command'; command: string; padding?: number };
  backup: string;
}

export function statuslineCommand(script: string): string {
  return `node ${JSON.stringify(script)}`;
}

export async function planStatusline(claudeHome: string, script: string): Promise<StatuslinePlan> {
  const settings = join(claudeHome, 'settings.json');
  const cur = existsSync(settings) ? JSON.parse(await readFile(settings, 'utf8')) : {};
  return { settings, current: cur.statusLine, next: { type: 'command', command: statuslineCommand(script) }, backup: `${settings}.kaizen-backup-${Date.now()}` };
}

export async function installStatusline(plan: StatuslinePlan): Promise<void> {
  const cur = existsSync(plan.settings) ? JSON.parse(await readFile(plan.settings, 'utf8')) : {};
  if (JSON.stringify(cur.statusLine) === JSON.stringify(plan.next)) return;
  if (existsSync(plan.settings)) await copyFile(plan.settings, plan.backup);
  await mkdir(kaizenHome(), { recursive: true });
  // Remember what was there before Ellery, once: a second install must not save Ellery's own line as "previous".
  if (!existsSync(prevFile())) await writeFile(prevFile(), JSON.stringify({ statusLine: cur.statusLine ?? null }, null, 2) + '\n');
  cur.statusLine = plan.next;
  await mkdir(dirname(plan.settings), { recursive: true });
  await writeFile(plan.settings, JSON.stringify(cur, null, 2) + '\n');
}

/** Put the person's previous status line back (or none). Returns what was restored. */
export async function removeStatusline(claudeHome: string): Promise<unknown> {
  const settings = join(claudeHome, 'settings.json');
  if (!existsSync(prevFile())) throw new Error('Ellery did not install a status line here.');
  const prev = JSON.parse(await readFile(prevFile(), 'utf8')).statusLine ?? undefined;
  const cur = existsSync(settings) ? JSON.parse(await readFile(settings, 'utf8')) : {};
  if (existsSync(settings)) await copyFile(settings, `${settings}.kaizen-backup-${Date.now()}`);
  if (prev === undefined) delete cur.statusLine;
  else cur.statusLine = prev;
  await writeFile(settings, JSON.stringify(cur, null, 2) + '\n');
  await rm(prevFile(), { force: true });
  return prev;
}
