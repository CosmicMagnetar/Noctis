import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { kaizenHome } from './ledger.js';
import type { Turn } from './chat.js';

/**
 * The adaptive layer: Noctis changes shape per task and per person.
 *
 *   solo – Kai codes: one agent, no planning call. Cheapest; for small, clear work.
 *   team – Kai manages: a planning call, then parts across agents. For big or unclear work.
 *
 * (Questions and decisions already have their own lanes in chat.ts.) The first guess comes from the
 * request itself, with no model call. Then results move it: solo work that keeps failing goes back to
 * the manager, and medium work the manager never splits stops paying for a plan. Only counts are
 * stored (~/.kaizen/person.json), never what was said; deleting the file resets it.
 */
export type WorkMode = 'solo' | 'team';
export type Size = 'small' | 'medium' | 'large';

export interface ModeStats {
  n: number;
  passed: number;
  kept: number;
  dropped: number;
  tokens: number;
  /** Plans that turned out to be one part. */
  single: number;
}

export interface Person {
  version: 1;
  modes: Partial<Record<`${WorkMode}:${Size}`, ModeStats>>;
  proposals: { shown: number; asIs: number; changed: number };
  asks: { answered: number; first: number };
  messages: { n: number; words: number; voice: number };
}

export interface Adapted {
  mode: WorkMode;
  size: Size;
  /** One plain sentence for the person: why this shape. */
  why: string;
  forced?: boolean;
}

export const emptyPerson = (): Person => ({
  version: 1, modes: {}, proposals: { shown: 0, asIs: 0, changed: 0 }, asks: { answered: 0, first: 0 }, messages: { n: 0, words: 0, voice: 0 },
});

const file = () => join(kaizenHome(), 'person.json');

export async function loadPerson(): Promise<Person> {
  if (!existsSync(file())) return emptyPerson();
  try {
    const p = JSON.parse(await readFile(file(), 'utf8')) as Person;
    if (p.version !== 1) return emptyPerson();
    const e = emptyPerson();
    return { ...e, ...p, proposals: { ...e.proposals, ...p.proposals }, asks: { ...e.asks, ...p.asks }, messages: { ...e.messages, ...p.messages } };
  } catch {
    return emptyPerson();
  }
}

let queue: Promise<unknown> = Promise.resolve();
/** Change the stored counts; writes are queued so parallel turns cannot lose one. Never throws. */
export function updatePerson(change: (p: Person) => void): Promise<void> {
  const next = queue.then(async () => {
    // A test that forgot its own KAIZEN_HOME must never write to the person's real profile.
    if (process.env.NODE_TEST_CONTEXT && !process.env.KAIZEN_HOME) return;
    const p = await loadPerson();
    change(p);
    await mkdir(kaizenHome(), { recursive: true });
    await writeFile(file() + '.tmp', JSON.stringify(p, null, 2), { mode: 0o600 });
    await rename(file() + '.tmp', file());
  }).catch(() => undefined);
  queue = next;
  return next;
}

export const resetPerson = (): Promise<void> => updatePerson((p) => void Object.assign(p, emptyPerson()));

// ---------- reading the request ----------

const VERBS = /\b(fix|add|implement|build|create|write|refactor|rename|remove|delete|update|upgrade|migrate|change|make|test|debug|review|plan|document|optimi[sz]e|port|move|install|set ?up|redesign|integrate|deploy|research)\b/gi;
const VAGUE = /\b(better|improve|overall|everything|whole|all of|entire|redesign|rework|overhaul|best|cool|nice|modern|somehow|something|etc|nicer|good|properly|clean(er)?|look)\b/i;
const BROAD = /\b(architecture|migrat\w+|security|auth\w*|payment\w*|database|schema|across|end[- ]to[- ]end|full[- ]stack|frontend and backend|from scratch|app|website|service|parallel)\b/i;
const NOT_SOLO = /\b(e-?mail|calendar|slack|send|message|book|on my (pc|mac|windows|laptop|phone|desktop)|windows machine|every (day|morning|monday|week|hour))\b/i;
const FILEISH = /(^|[\s`"'(])[\w./-]+\.[a-z]{1,5}\b/gi;
// The person asks for the work to be split: "in four parts", "one per agent", "split it across Codex and Hermes".
const SPLIT = /\b(split|in (two|three|four|five|six|\d+) (independent )?(parts|pieces|tasks)|(one|a part) (per|for each) (agent|harness)|every (agent|harness)|all (the |four |three )?(agents|harnesses)|in parallel)\b/i;
const SPECIFIC = /`[^`]+`|\b\w+\(\)|\bline \d+|\btypo\b|\brename\b|\bversion\b/i;

/** Clear enough to hand to one agent as it stands: names an action and a target, and leans on nothing unsaid. */
export function isClear(text: string): boolean {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  const named = SPECIFIC.test(text) || text.match(FILEISH) !== null;
  return words >= 3 && text.match(VERBS) !== null && (named || !/\b(it|this|that|these|those|them|here|same|again|like before)\b/i.test(text));
}

/** How big a request looks, from the words alone. */
export function sizeOf(text: string): { size: Size; why: string } {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  const verbs = new Set([...text.matchAll(VERBS)].map((m) => m[0].toLowerCase())).size;
  const files = new Set([...text.matchAll(FILEISH)].map((m) => m[0].trim())).size;
  // List items at the start of a line, or numbered inline: "(1) slugify, (2) truncate".
  const items = Math.max((text.match(/^\s*(\d+[.)]|[-*•])\s+/gm) ?? []).length, (text.match(/(^|\s)\(\d+\)\s/g) ?? []).length);
  let score = 0;
  if (words > 25) score++;
  if (words > 80) score += 2;
  if (verbs >= 3) score++;
  if (verbs >= 5) score++;
  if (items >= 2) score += 2;
  if (files >= 4) score++;
  if (VAGUE.test(text)) score += 2;
  if (BROAD.test(text)) score += 2;
  if (SPLIT.test(text)) score += 3;
  if (SPECIFIC.test(text) || files === 1) score--;
  if (score <= 0) return { size: 'small', why: 'one small, clear change' };
  if (score <= 2) return { size: 'medium', why: 'a medium-sized piece of work' };
  return { size: 'large', why: SPLIT.test(text) ? 'you asked for it split up' : items >= 2 ? 'several pieces of work' : VAGUE.test(text) ? 'open-ended work that needs planning' : 'a large piece of work' };
}

/** Chance this shape works, starting optimistic and corrected by results (2 passes in 3 before any evidence). */
const rate = (s?: ModeStats) => ((s?.passed ?? 0) + 2) / ((s?.n ?? 0) + 3);

export function adapt(text: string, person: Person, opts: { force?: WorkMode; agents: number; needsManager?: boolean }): Adapted {
  const { size, why } = sizeOf(text);
  if (opts.force) return { mode: opts.force, size, why: 'you picked it', forced: true };
  if (!opts.agents || opts.needsManager || NOT_SOLO.test(text)) return { mode: 'team', size, why: 'it may need other tools or machines, so Kai plans it' };
  if (!isClear(text)) return { mode: 'team', size, why: 'Kai checks what you mean first' };
  const solo = person.modes[`solo:${size}`];
  const team = person.modes[`team:${size}`];
  if (size === 'small') {
    if (rate(solo) < 0.5) return { mode: 'team', size, why: 'small, but working alone has been failing here, so Kai plans it' };
    return { mode: 'solo', size, why: `${why}, so no planning call` };
  }
  if (size === 'medium' && team && team.n >= 5 && team.single / team.n >= 0.7 && rate(solo) >= 0.5) {
    return { mode: 'solo', size, why: 'plans for work this size usually end up as one part, so Kai skips planning' };
  }
  return { mode: 'team', size, why: `${why}, so Kai plans and splits it` };
}

/** "/solo …" and "/team …" pick the shape by hand. */
export function forcedMode(message: string): { mode?: WorkMode; message: string } {
  const m = message.match(/^\s*\/(solo|team)\b\s*/i);
  return m ? { mode: m[1]!.toLowerCase() as WorkMode, message: message.slice(m[0].length).trim() } : { message };
}

// ---------- learning the person ----------

const stats = (p: Person, mode: WorkMode, size: Size): ModeStats => (p.modes[`${mode}:${size}`] ??= { n: 0, passed: 0, kept: 0, dropped: 0, tokens: 0, single: 0 });

export function noteFinished(p: Person, a: Pick<Adapted, 'mode' | 'size'>, r: { passed: boolean; tokens: number; parts: number }): void {
  const s = stats(p, a.mode, a.size);
  s.n++;
  if (r.passed) s.passed++;
  s.tokens += r.tokens;
  if (r.parts === 1) s.single++;
}

export function noteVerdict(p: Person, a: Pick<Adapted, 'mode' | 'size'>, keep: boolean): void {
  const s = stats(p, a.mode, a.size);
  if (keep) s.kept++;
  else s.dropped++;
}

/** What this message says about how the person works: answers to questions, changes to plans, length, voice. */
export function noteMessage(p: Person, message: string, history: Turn[], started: boolean, voice: boolean): void {
  p.messages.n++;
  p.messages.words += Math.min(400, message.trim().split(/\s+/).filter(Boolean).length);
  if (voice) p.messages.voice++;
  const last = history.at(-1);
  if (last?.proposal) {
    if (started) p.proposals.asIs++;
    else p.proposals.changed++;
  }
  if (last?.ask) {
    p.asks.answered++;
    if (/^\s*(1[.):]?\s*)?a\b/i.test(message) || /\b(you (pick|decide|choose)|recommended)\b/i.test(message)) p.asks.first++;
  }
}

export interface Trait {
  label: string;
  /** The instruction the manager reads. */
  line: string;
  evidence: string;
}

/** What Noctis has learned about the person. Empty until there is enough evidence. */
export function traits(p: Person): Trait[] {
  const out: Trait[] = [];
  const pct = (a: number, b: number) => Math.round((100 * a) / Math.max(1, b));
  if (p.asks.answered >= 6 && p.asks.first / p.asks.answered >= 0.8) out.push({ label: 'Trusts Kai\'s first option', line: 'usually takes your first option: decide small choices yourself and ask fewer questions', evidence: `${p.asks.first} of ${p.asks.answered} answers` });
  const seen = p.proposals.asIs + p.proposals.changed;
  if (seen >= 6 && p.proposals.changed / seen >= 0.4) out.push({ label: 'Likes to shape the plan', line: 'often changes plans: state assumptions clearly and keep parts easy to move', evidence: `changed ${p.proposals.changed} of ${seen} plans` });
  if (seen >= 8 && p.proposals.asIs / seen >= 0.9) out.push({ label: 'Starts plans as they are', line: 'starts plans unchanged: keep plan explanations to one sentence', evidence: `${pct(p.proposals.asIs, seen)}% of ${seen} plans` });
  if (p.messages.n >= 8) {
    const avg = p.messages.words / p.messages.n;
    if (avg <= 14) out.push({ label: 'Writes briefly', line: 'writes briefly: work out the intent and answer briefly', evidence: `about ${Math.round(avg)} words a message` });
    if (avg >= 60) out.push({ label: 'Gives full detail', line: 'gives detailed briefs: follow every stated point', evidence: `about ${Math.round(avg)} words a message` });
    if (p.messages.voice / p.messages.n >= 0.5) out.push({ label: 'Talks by voice', line: 'mostly speaks: expect dictation errors and confirm names', evidence: `${pct(p.messages.voice, p.messages.n)}% by voice` });
  }
  return out;
}

/** One line for the manager's message (never its system prompt, so the prompt cache survives). */
export function personLine(p: Person): string {
  const t = traits(p);
  return t.length ? `The person ${t.map((x) => x.line).join('; ')}.` : '';
}

/** For the app: the traits and how each shape has been doing. */
export function personReport(p: Person): { traits: Array<Pick<Trait, 'label' | 'evidence'>>; modes: Array<{ mode: WorkMode; size: Size; runs: number; passedPct: number; avgTokens: number; kept: number }> } {
  return {
    traits: traits(p).map(({ label, evidence }) => ({ label, evidence })),
    modes: Object.entries(p.modes).map(([k, s]) => {
      const [mode, size] = k.split(':') as [WorkMode, Size];
      return { mode, size, runs: s!.n, passedPct: Math.round((100 * s!.passed) / Math.max(1, s!.n)), avgTokens: Math.round(s!.tokens / Math.max(1, s!.n)), kept: s!.kept };
    }),
  };
}

/** The parts of a plan as far as shape goes. */
export interface PlanPart {
  id: string;
  title: string;
  prompt: string;
  harness?: string;
  dependsOn?: string[];
  job?: string;
  node?: string;
  forge?: unknown;
  connectors?: string[];
  files?: string[];
  skills?: string[];
  kind?: string;
}

/**
 * How many parts can run at once at the widest point of the plan's dependency graph. 1 means the
 * plan is a chain: every part waits for the one before.
 */
export function planWidth(parts: Pick<PlanPart, 'id' | 'dependsOn'>[]): number {
  const level = new Map<string, number>();
  const of = (id: string, seen = new Set<string>()): number => {
    if (level.has(id)) return level.get(id)!;
    const p = parts.find((x) => x.id === id);
    if (!p || seen.has(id)) return 0;
    seen.add(id);
    const l = Math.max(0, ...(p.dependsOn ?? []).filter((d) => parts.some((x) => x.id === d)).map((d) => of(d, seen) + 1));
    level.set(id, l);
    return l;
  };
  const counts = new Map<number, number>();
  for (const p of parts) counts.set(of(p.id), (counts.get(of(p.id)) ?? 0) + 1);
  return Math.max(0, ...counts.values());
}

/**
 * Team mode pays off only for work that splits: on a chain of dependent steps, handing off between
 * agents loses context at every step (multi-agent studies: -39% to -70% on sequential work, +81% on
 * parallel). So a plan whose parts form a chain, all code on this machine for the same agent (or
 * none named), runs as one part that does the steps in order. Returns undefined to keep the plan.
 */
export function chainToSolo<T extends PlanPart>(parts: T[]): T | undefined {
  if (parts.length < 2 || planWidth(parts) !== 1) return undefined;
  if (parts.some((p) => (p.job && p.job !== 'code') || p.node || p.forge || p.connectors?.length)) return undefined;
  const named = new Set(parts.map((p) => p.harness).filter(Boolean));
  if (named.size > 1) return undefined;
  // In dependency order (planWidth 1 means each level has one part).
  const order = [...parts].sort((a, b) => depth(parts, a) - depth(parts, b));
  const first = order[0]!;
  const uniq = <X>(xs: X[]) => [...new Set(xs)];
  return {
    ...first,
    id: first.id,
    title: order.map((p) => p.title).join(', then ').slice(0, 120),
    prompt: `Do these steps in order, in this one checkout. Each builds on the one before; finish and check each before the next.\n\n${order.map((p, i) => `Step ${i + 1}: ${p.title}\n${p.prompt}`).join('\n\n')}`,
    dependsOn: [],
    files: uniq(order.flatMap((p) => p.files ?? [])),
    skills: uniq(order.flatMap((p) => p.skills ?? [])),
    ...(named.size ? { harness: [...named][0] } : {}),
  };
}

function depth(parts: Pick<PlanPart, 'id' | 'dependsOn'>[], p: Pick<PlanPart, 'id' | 'dependsOn'>, seen = new Set<string>()): number {
  if (seen.has(p.id)) return 0;
  seen.add(p.id);
  return Math.max(0, ...(p.dependsOn ?? []).map((d) => parts.find((x) => x.id === d)).filter(Boolean).map((x) => depth(parts, x!, seen) + 1));
}
