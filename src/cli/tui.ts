import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { kaizenHome, when, type Gauge } from '../core/ledger.js';
import { kTok } from './commands.js';

/**
 * TUI v2 pieces kept apart from the Ink view so they can be tested: themes, the /model picker's
 * choices, the side panel's lines, layout by width, one-key keep/drop/diff and a frame limiter.
 */

// ---- themes ----

export type ThemeName = 'dark' | 'light' | 'mono';
export const THEME_NAMES: ThemeName[] = ['dark', 'light', 'mono'];

/** The app's chrome: borders, the accent, chips. Kai's own colours and Markdown stay as they are. */
export interface Theme {
  accent?: string;
  border?: string;
  warn?: string;
  chipBg?: string;
  chipFg?: string;
}

export const THEMES: Record<ThemeName, Theme> = {
  dark: { accent: '#e6b884', border: '#514a40', warn: '#f5b041', chipBg: '#392d24', chipFg: '#f3ebe0' },
  light: { accent: '#854721', border: '#a48d76', warn: '#a8620a', chipBg: '#efe1cf', chipFg: '#3b271e' },
  // No colour at all: for screen readers, recordings and terminals that draw colours badly.
  mono: {},
};

const tuiFile = () => join(kaizenHome(), 'tui.json');

export function loadTheme(): ThemeName {
  try {
    const t = JSON.parse(readFileSync(tuiFile(), 'utf8')).theme;
    return THEME_NAMES.includes(t) ? t : 'dark';
  } catch {
    return 'dark';
  }
}

export async function saveTheme(name: ThemeName): Promise<void> {
  const file = tuiFile();
  let raw: Record<string, unknown> = {};
  try { if (existsSync(file)) raw = JSON.parse(readFileSync(file, 'utf8')); } catch { /* a broken file is replaced */ }
  await mkdir(kaizenHome(), { recursive: true });
  await writeFile(file, JSON.stringify({ ...raw, theme: name }, null, 2) + '\n');
}

/** "/theme" cycles; "/theme light" picks one. Undefined for a name that is not a theme. */
export function pickTheme(current: ThemeName, arg?: string): ThemeName | undefined {
  if (!arg) return THEME_NAMES[(THEME_NAMES.indexOf(current) + 1) % THEME_NAMES.length]!;
  const t = arg.toLowerCase() as ThemeName;
  return THEME_NAMES.includes(t) ? t : undefined;
}

// ---- /model ----

export interface ModelChoice {
  id: string;
  label: string;
  hint: string;
  /** Set as ELLERY_BRAIN; undefined clears it. */
  brain?: string;
  /** Prefer this agent's model for planning and review. */
  harness?: 'codex';
}

/** What Kai can think with: auto, Codex when installed, then every open provider that is set up. */
export function modelChoices(o: { codex: boolean; providers: Array<{ id: string; model: string }>; envBrain?: string }): ModelChoice[] {
  const out: ModelChoice[] = [{ id: 'auto', label: 'Auto', hint: 'the strongest model you are signed in to' }];
  if (o.codex) out.push({ id: 'codex', label: 'Codex', hint: 'plan and review with Codex', harness: 'codex' });
  for (const p of o.providers) out.push({ id: `${p.id}/${p.model}`, label: `${p.id}/${p.model}`, hint: 'called directly, no agent prompt', brain: `${p.id}/${p.model}` });
  if (o.envBrain && !out.some((c) => c.brain === o.envBrain)) out.push({ id: o.envBrain, label: o.envBrain, hint: 'from ELLERY_BRAIN', brain: o.envBrain });
  return out;
}

/** "/model qwen/qwen3-coder" also takes a model the list does not show. */
export function choiceFor(arg: string, list: ModelChoice[]): ModelChoice {
  const a = arg.trim();
  return list.find((c) => c.id.toLowerCase() === a.toLowerCase()) ?? { id: a, label: a, hint: 'typed', brain: a };
}

export function applyModel(c: ModelChoice, env: NodeJS.ProcessEnv = process.env): void {
  if (c.brain) env.ELLERY_BRAIN = c.brain;
  else delete env.ELLERY_BRAIN;
}

// ---- layout ----

export interface Layout {
  /** Under 80 columns: short footer, no portrait, the side panel under the chat. */
  narrow: boolean;
  /** The side panel sits beside the chat only when there is room for both. */
  panelBeside: boolean;
  panelWidth: number;
}

export function layoutFor(cols: number | undefined): Layout {
  const c = cols || 80;
  return { narrow: c < 80, panelBeside: c >= 100, panelWidth: Math.min(40, Math.max(28, Math.floor(c * 0.3))) };
}

// ---- side panel ----

export interface PanelInput {
  fuel: Gauge[];
  spent: Record<string, number>;
  parts?: Array<{ title: string; status: string }>;
  files?: string[];
  model?: string;
  /** The running plan's token budget (manager.tokenBudget) and what it has used. */
  budget?: { used: number; limit: number };
}

export interface PanelSection { title: string; lines: string[] }

const MARKS: Record<string, string> = { passed: '✓', failed: '✗', error: '!', skipped: '–', running: '◐', pending: '○' };

/** "plan budget 160k of 200k (80%)", with a mark once it warns or is used up. */
export function budgetLine(b: { used: number; limit: number }): string {
  const pct = Math.min(999, Math.round((100 * b.used) / b.limit));
  return `${pct >= 100 ? '✗ ' : pct >= 80 ? '! ' : ''}plan budget ${kTok(b.used)} of ${kTok(b.limit)} (${pct}%)`;
}

/** Limits, tokens, the plan and changed files: what you glance at while agents work. */
export function panelSections(p: PanelInput, now = Date.now()): PanelSection[] {
  const limits = p.fuel.map((g) => {
    if (g.state === 'out') return `${g.harness} out${g.resetsAt && g.resetsAt > now ? ` until ${when(g.resetsAt)}` : ''}`;
    return `${g.harness} ${g.usedPct === undefined ? g.state : `${Math.round(g.usedPct)}%`}${g.reason ? ` · ${g.reason}` : ''}`;
  });
  const total = Object.values(p.spent).reduce((a, b) => a + b, 0);
  const tokens = Object.entries(p.spent).sort((a, b) => b[1] - a[1]).map(([h, n]) => `${h} ${kTok(n)}`);
  const parts = p.parts ?? [];
  const files = p.files ?? [];
  return [
    { title: 'Model', lines: [p.model ?? 'auto'] },
    { title: 'Limits', lines: limits.length ? limits : ['no agent checked yet'] },
    { title: `Tokens${total ? ` · ${kTok(total)}` : ''}`, lines: [...(tokens.length ? tokens : ['nothing spent yet']), ...(p.budget ? [budgetLine(p.budget)] : [])] },
    { title: `Plan${parts.length ? ` · ${parts.filter((x) => x.status === 'passed').length}/${parts.length}` : ''}`, lines: parts.length ? parts.map((x) => `${MARKS[x.status] ?? '○'} ${x.title}`) : ['no plan running'] },
    { title: `Changed${files.length ? ` · ${files.length}` : ''}`, lines: files.length ? [...files.slice(0, 8), ...(files.length > 8 ? [`… ${files.length - 8} more · /diff`] : [])] : ['no changes waiting'] },
  ];
}

// ---- one key after a run ----

/**
 * After a run or plan finishes with changes, k keeps, v views the diff and d asks to drop: a
 * second d drops, any other key cancels, so one stray key never throws work away. Works only
 * while nothing is typed; any other key is ordinary typing.
 */
export function afterRunKey(ch: string, o: { waiting: boolean; text: string; ctrl?: boolean; meta?: boolean; dropArmed?: boolean }): '/keep' | '/drop' | '/diff' | 'arm-drop' | undefined {
  if (!o.waiting || o.text || o.ctrl || o.meta) return undefined;
  if (ch === 'd') return o.dropArmed ? '/drop' : 'arm-drop';
  return ch === 'k' ? '/keep' : ch === 'v' ? '/diff' : undefined;
}

// ---- streaming ----

/**
 * Calls fn at most once per `ms` (about 30 frames a second), always with the latest state:
 * a model streaming hundreds of tokens a second no longer redraws the screen for each one.
 */
export function frameLimiter(fn: () => void, ms = 33, clock: { now: () => number; set: (f: () => void, ms: number) => unknown; clear: (t: unknown) => void } = {
  now: Date.now, set: (f, d) => setTimeout(f, d), clear: (t) => clearTimeout(t as NodeJS.Timeout),
}): { (): void; flush(): void; cancel(): void } {
  let last = 0;
  let timer: unknown;
  const run = () => { timer = undefined; last = clock.now(); fn(); };
  const call = () => {
    if (timer !== undefined) return;
    const wait = last + ms - clock.now();
    if (wait <= 0) run();
    else timer = clock.set(run, wait);
  };
  call.flush = () => { if (timer !== undefined) clock.clear(timer); run(); };
  call.cancel = () => { if (timer !== undefined) clock.clear(timer); timer = undefined; };
  return call;
}
