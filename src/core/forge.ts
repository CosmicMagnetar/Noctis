import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isReadOnlyAgent } from '../adapters/index.js';
import { extraAgents, loadAgents, saveAgent } from '../agents/registry.js';
import { kaizenHome } from '../node/client.js';
import { ollamaModel } from './chat.js';
import type { KaizenConfig } from './config.js';
import { NoHarnessError, route, specialty, type FuelMap, type Reorder } from './router.js';
import { loadProfiles, type AgentProfiles } from './profiles.js';
import type { HarnessId, Profile, TaskKind } from './types.js';

/**
 * The forge: when no agent on this machine fits a job, Ellery builds a makeshift one.
 *
 * A makeshift harness is two things: a specialist system prompt written for the job (the role,
 * how to work, what to hand back), and, when the only engine left is a plain chat model, a small
 * generated program that turns that model into an agent that can read and write files in the run's
 * checkout. It is saved, so the next job of the same kind starts at once.
 *
 * Engines, best first: a full agent you already have (it gets the specialist prompt), a chat model
 * you added (an OpenAI-compatible API), a local Ollama model. With none of those, Ellery says
 * plainly what to install.
 */

export { NoHarnessError };

export interface Specialist {
  /** Short id used in the makeshift agent's name, e.g. "writer". */
  slug: string;
  role: string;
  instructions: string;
}

/** Specialists Ellery knows how to make without asking a model. The first match wins. */
const SPECIALISTS: Array<Specialist & { match: RegExp }> = [
  {
    slug: 'translator', match: /\b(translate|translation|locali[sz]e|i18n)\b/i,
    role: 'a native-level translator',
    instructions: 'Keep meaning, tone and formatting. Do not translate code, names or placeholders. Note any phrase that has no clean equivalent.',
  },
  {
    slug: 'data', match: /\b(csv|spreadsheet|excel|xlsx|dataset|data ?frame|chart|graph|plot|statistic|analy[sz]e (the )?data|sql)\b/i,
    role: 'a careful data analyst',
    instructions: 'Load the data before you reason about it. Write any analysis as a small, rerunnable script next to the data. Report numbers with their units and how you got them. Never invent values.',
  },
  {
    slug: 'web', match: /\b(website|web ?page|landing page|html|css|frontend|front-end|ui|component|react|tailwind)\b/i,
    role: 'a front-end developer with a designer\'s eye',
    instructions: 'Build plain, accessible pages that work without a build step unless the project already has one. Keep styles in one place. Check it reads well on a phone.',
  },
  {
    slug: 'writer', match: /\b(write|draft|essay|article|blog|post|readme|docs?|documentation|letter|email|copy|story|summar(y|ize)|report)\b/i,
    role: 'a clear, plain-spoken writer',
    instructions: 'Write for a reader who is busy and not an expert. Lead with the point. Short sentences, concrete words, no filler. Save the writing as Markdown in a sensibly named file.',
  },
  {
    slug: 'research', match: /\b(research|compare|find out|look up|investigate|pros and cons|options for|which is best|evaluate)\b/i,
    role: 'a thorough researcher',
    instructions: 'Separate what you know from what you assume. Compare options in a short table with the criteria that matter to the person. End with one recommendation and why. Save it as research.md.',
  },
  {
    slug: 'automation', match: /\b(script|automate|automation|cron|schedule|shell|bash|batch|rename (all|every)|organi[sz]e (my )?files)\b/i,
    role: 'a cautious automation engineer',
    instructions: 'Write one script that does the job, with a dry-run mode that is the default. Never delete; move to a backup folder instead. Explain how to run it in two lines.',
  },
  {
    slug: 'designer', match: /\b(logo|icon|svg|illustration|diagram|mockup|wireframe|poster|banner)\b/i,
    role: 'a graphic designer who works in SVG and HTML',
    instructions: 'Produce vector output (SVG) or a single HTML page. Use a small palette and generous spacing. Save every asset with a descriptive file name.',
  },
];

const BY_KIND: Record<TaskKind, Specialist> = {
  plan: { slug: 'planner', role: 'a pragmatic planner', instructions: 'Break the goal into small, ordered steps with a done-when for each. Name risks and the cheapest way to check them. Do not change files.' },
  implement: { slug: 'builder', role: 'a careful software engineer', instructions: 'Read the relevant files first. Make the smallest change that fully solves the task, in the project\'s own style.' },
  debug: { slug: 'debugger', role: 'a methodical debugger', instructions: 'Reproduce the problem first. Find the root cause, not a symptom. Fix it with the smallest change and say how you confirmed it.' },
  mechanical: { slug: 'editor', role: 'a precise editor', instructions: 'Make exactly the mechanical change asked for, everywhere it applies, and nothing else.' },
  review: { slug: 'reviewer', role: 'a sharp code reviewer', instructions: 'List real problems only, most serious first, each with the file and line and a concrete fix. Do not change files.' },
  explain: { slug: 'explainer', role: 'a patient teacher', instructions: 'Explain in plain words for someone new to this, with one small example. Do not change files.' },
};

export function pickSpecialist(task: string, kind: TaskKind): Specialist {
  return knownSpecialist(task) ?? BY_KIND[kind];
}

/** A specialist from the list above, or undefined when the job is none of those. */
export function knownSpecialist(task: string): Specialist | undefined {
  const hit = SPECIALISTS.find((s) => s.match.test(task));
  return hit ? { slug: hit.slug, role: hit.role, instructions: hit.instructions } : undefined;
}

/** Asks a model one question and returns its text: the quickest backend the person has. */
export type Ask = (prompt: string, system: string) => Promise<string>;

const DESIGN_SYSTEM = `You design a makeshift specialist for a job no installed AI agent is a specialist for.
Reply with JSON only: {"role":"a/an <specialist, 2-6 words>","instructions":"3-5 short imperative sentences: how this specialist works, what to check, what files to hand back"}.
The role is a real human profession that fits the job (e.g. "a tax accountant", "a recipe developer"). Instructions are plain, concrete and safe: never send, buy, post or delete anything.`;

/**
 * When the job is none of the specialists Ellery knows, a quick model writes one: the role and how
 * it works. This is the makeshift harness's system prompt. Undefined when no model answers in time
 * or the answer is unusable, and the forge falls back to a role by task kind.
 */
export async function designSpecialist(task: string, ask: Ask, timeoutMs = 20_000): Promise<Specialist | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const answer = await Promise.race([
    ask(`Job: ${task.slice(0, 1500)}`, DESIGN_SYSTEM).catch(() => ''),
    new Promise<string>((r) => { timer = setTimeout(() => r(''), timeoutMs); }),
  ]).finally(() => clearTimeout(timer));
  const { extractJson } = await import('./manager.js');
  const j = extractJson(answer) as { role?: unknown; instructions?: unknown } | undefined;
  const role = typeof j?.role === 'string' ? j.role.replace(/[\r\n]+/g, ' ').trim().slice(0, 60) : '';
  const instructions = typeof j?.instructions === 'string' ? j.instructions.replace(/\s+/g, ' ').trim().slice(0, 600) : '';
  if (!/^an? \S/i.test(role) || instructions.length < 20) return undefined;
  return { slug: slugOf(role.replace(/^an? /i, '')), role, instructions };
}

/** quickAsk, found only if the forge needs it: routing that never forges pays nothing. */
export const lazyAsk = (): Ask => async (prompt, system) => {
  const ask = await quickAsk();
  if (!ask) throw new Error('no chat model');
  return ask(prompt, system);
};

/** The default Ask: the fastest model Ellery found (a local one when there is one). */
export async function quickAsk(): Promise<Ask | undefined> {
  const { pickBackends } = await import('./chat.js');
  const b = await pickBackends().catch(() => undefined);
  const m = b?.fast;
  return m ? (prompt, system) => m.ask(prompt, { system, tier: 'fast' }) : undefined;
}

const READ_ONLY_KINDS: TaskKind[] = ['plan', 'review', 'explain'];

/** The makeshift system prompt. It sits in front of the task, whatever engine runs it. */
export function specialistBrief(s: Pick<Specialist, 'role' | 'instructions'>, readOnly = false): string {
  return [
    `For this task you are ${s.role}. Ellery built this role because none of the installed agents is a specialist for it.`,
    s.instructions,
    readOnly ? 'Do not modify files.' : 'Work only inside the current folder.',
    'If something is unclear, make the most reasonable assumption, keep it easy to change, and say what you assumed.',
  ].join('\n');
}

export type Engine =
  | { type: 'harness'; harness: HarnessId }
  | { type: 'api'; endpoint: string; model: string; apiKeyEnv?: string; label: string };

/** Agents in the order Ellery trusts them with file changes. */
const HARNESS_PRIORITY: HarnessId[] = ['claude', 'codex', 'opencode', 'gemini', 'hermes'];

const ollamaHost = () => process.env.OLLAMA_HOST?.replace(/\/$/, '') || 'http://127.0.0.1:11434';

/** The best engine for a makeshift agent, by priority. */
export async function chooseEngine(available: Set<HarnessId>, opts: { allowHarness?: boolean } = {}): Promise<Engine | undefined> {
  if (opts.allowHarness !== false) {
    const ranked = [...HARNESS_PRIORITY.filter((h) => available.has(h)), ...[...available].filter((h) => !HARNESS_PRIORITY.includes(h))];
    const h = ranked.find((id) => !isReadOnlyAgent(id) && !id.startsWith('forged-'));
    if (h) return { type: 'harness', harness: h };
  }
  const api = extraAgents().find((x) => x.def.api && available.has(x.id));
  if (api?.def.api) return { type: 'api', endpoint: api.def.api.endpoint, model: api.def.api.model, apiKeyEnv: api.def.api.apiKeyEnv, label: api.adapter.name };
  const local = process.env.KAIZEN_NO_OLLAMA ? undefined : await ollamaModel();
  if (local) return { type: 'api', endpoint: `${ollamaHost()}/v1`, model: local, label: `${local} (local)` };
  return undefined;
}

export interface ForgedAgent {
  id: string;
  role: string;
  brief: string;
  engine: Engine;
  createdAt: string;
  uses: number;
}

const forgeDir = () => join(kaizenHome(), 'forged');
const indexFile = () => join(forgeDir(), 'index.json');

export async function listForged(): Promise<ForgedAgent[]> {
  if (!existsSync(indexFile())) return [];
  try {
    return JSON.parse(await readFile(indexFile(), 'utf8')) as ForgedAgent[];
  } catch {
    return [];
  }
}

async function saveForged(all: ForgedAgent[]): Promise<void> {
  await mkdir(forgeDir(), { recursive: true });
  await writeFile(indexFile(), JSON.stringify(all, null, 2));
}

/**
 * The generated program for a chat-only engine. It sends the specialist prompt, the task and the
 * folder's files to the model, then writes the files the model returns, never outside the folder.
 * It is plain Node with no dependencies so it starts in milliseconds.
 */
export function glueScript(a: { id: string; brief: string; engine: Extract<Engine, { type: 'api' }>; readOnly: boolean }): string {
  const config = { id: a.id, brief: a.brief, endpoint: a.engine.endpoint.replace(/\/$/, ''), model: a.engine.model, apiKeyEnv: a.engine.apiKeyEnv ?? null, readOnly: a.readOnly };
  return `#!/usr/bin/env node
// Makeshift agent "${a.id}", generated by Ellery's forge. Safe to read, edit or delete.
// Usage: node run.mjs "<task>"   (runs in the current folder)
import { readdirSync, readFileSync, statSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, dirname, sep } from 'node:path';

const C = ${JSON.stringify(config, null, 2)};
const task = process.argv.slice(2).join(' ').trim();
if (!task) { console.error('Give a task.'); process.exit(2); }
const root = process.cwd();
const SKIP = new Set(['.git', 'node_modules', 'dist', 'build', '.kaizen', '.venv', '__pycache__']);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name) || out.length >= 300) continue;
    const p = join(dir, name);
    const s = statSync(p);
    if (s.isDirectory()) walk(p, out); else out.push({ path: relative(root, p), size: s.size });
  }
  return out;
}

const files = walk(root);
// Send the files the task names, then small text files, up to about 40 KB.
let budget = 40_000;
const shown = [];
const named = files.filter((f) => task.includes(f.path) || task.includes(f.path.split(sep).pop()));
for (const f of [...named, ...files.filter((f) => !named.includes(f))]) {
  if (f.size > 12_000 || f.size > budget) continue;
  const text = readFileSync(join(root, f.path), 'utf8');
  if (text.includes('\\u0000')) continue;
  shown.push('--- ' + f.path + '\\n' + text);
  budget -= f.size;
}

const contract = C.readOnly
  ? 'Answer in Markdown. Do not output files.'
  : 'To create or replace a file, output it as a fenced block whose info line is file:<relative path>, for example:\\n\`\`\`file:notes/plan.md\\n...whole file...\\n\`\`\`\\nAlways output the whole file. Then end with a short handoff: what you changed, what you decided, what is left.';
const system = C.brief + '\\n' + contract;
const user = 'Task: ' + task + '\\n\\nFiles here (' + files.length + '):\\n' + files.map((f) => f.path).join('\\n') + '\\n\\n' + shown.join('\\n\\n');

const key = C.apiKeyEnv ? process.env[C.apiKeyEnv] : undefined;
if (C.apiKeyEnv && !key) { console.error('Set ' + C.apiKeyEnv + ' first.'); process.exit(1); }
const res = await fetch(C.endpoint + '/chat/completions', {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(key ? { authorization: 'Bearer ' + key } : {}) },
  body: JSON.stringify({ model: C.model, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }),
});
if (!res.ok) { console.error(C.id + ': the model answered ' + res.status); process.exit(1); }
const j = await res.json();
const text = (j.choices?.[0]?.message?.content ?? '').replace(/<think>[\\s\\S]*?<\\/think>/g, '').trim();
if (!text) { console.error(C.id + ': empty answer'); process.exit(1); }

const written = [];
if (!C.readOnly) {
  const re = /\`\`\`file:([^\\n\`]+)\\n([\\s\\S]*?)\`\`\`/g;
  for (const m of text.matchAll(re)) {
    const rel = m[1].trim();
    const target = resolve(root, rel);
    if (!target.startsWith(root + sep) || rel.split(/[\\\\/]/).includes('.git')) { console.error('refused to write ' + rel); continue; }
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, m[2]);
    written.push(rel);
  }
}
const handoff = text.replace(/\`\`\`file:[^\\n\`]+\\n[\\s\\S]*?\`\`\`/g, '').trim();
console.log((written.length ? 'Wrote ' + written.join(', ') + '\\n' : '') + handoff);
`;
}

const slugOf = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'helper';

export interface ForgeRequest {
  task: string;
  kind: TaskKind;
  available: Set<HarnessId>;
  /** A role the manager asked for, when the gap is a capability rather than a missing agent. */
  role?: string;
  instructions?: string;
  /** Use only chat engines: no full agent fits this kind. */
  noHarness?: boolean;
  /** Lets a model write the specialist when the job is none Ellery knows (see designSpecialist). */
  design?: Ask;
}

/**
 * Build (or reuse) a makeshift agent for the task and return the profile to run it with.
 * Adds the new agent's id to `available`.
 */
export async function forge(req: ForgeRequest): Promise<{ profile: Profile; agent: ForgedAgent }> {
  const known = knownSpecialist(req.task);
  const designed = !req.role && !known && req.design ? await designSpecialist(req.task, req.design) : undefined;
  const base = known ?? designed ?? BY_KIND[req.kind];
  const spec: Specialist = req.role ? { slug: slugOf(req.role.replace(/^an? /i, '')), role: req.role, instructions: req.instructions || base.instructions } : base;
  const readOnly = READ_ONLY_KINDS.includes(req.kind);
  const engine = await chooseEngine(req.available, { allowHarness: !req.noHarness });
  if (!engine) {
    throw new Error(
      'Ellery could not find any AI to do this. Install one of these and try again: Claude Code (npm i -g @anthropic-ai/claude-code), Codex (npm i -g @openai/codex), or Ollama (https://ollama.com) with a small model such as "ollama pull qwen3:4b".',
    );
  }
  const brief = specialistBrief(spec, readOnly);
  const id = `forged-${spec.slug}${engine.type === 'api' ? `-${slugOf(engine.model).slice(0, 12)}` : ''}${readOnly ? '-ro' : ''}`;
  const all = await listForged();
  const prev = all.find((a) => a.id === id);
  const agent: ForgedAgent = { id, role: spec.role, brief, engine, createdAt: prev?.createdAt ?? new Date().toISOString(), uses: (prev?.uses ?? 0) + 1 };

  let profile: Profile;
  if (engine.type === 'harness') {
    // A full agent gets the specialist prompt in front of the task.
    profile = { harness: engine.harness, brief, readOnly: readOnly || undefined, forged: id };
  } else {
    const dir = join(forgeDir(), id);
    await mkdir(dir, { recursive: true });
    const script = join(dir, 'run.mjs');
    await writeFile(script, glueScript({ id, brief, engine, readOnly }));
    await chmod(script, 0o755);
    await writeFile(join(dir, 'prompt.md'), `${brief}\n`);
    await saveAgent(id, { name: `Makeshift ${spec.slug} (${engine.label})`, strengths: `makeshift ${spec.role}, built by Ellery on ${engine.label}`, cli: { command: process.execPath, args: [script, '{prompt}'] } });
    await loadAgents();
    req.available.add(id);
    profile = { harness: id, readOnly: readOnly || undefined, forged: id };
  }
  await saveForged([...all.filter((a) => a.id !== id), agent]);
  return { profile, agent };
}

export interface RouteExtras {
  fuel?: FuelMap;
  agents?: AgentProfiles;
  learn?: Reorder;
  /** The manager's request for a specialist, when the gap is a skill none of the agents has. */
  forgeHint?: { role: string; instructions?: string };
  onForge?: (agent: ForgedAgent) => void;
  /** Lets a model write the makeshift agent's role when no known specialist fits. */
  design?: Ask;
}

/** Route by each agent's strengths and fuel; when nothing here fits, forge a makeshift agent. */
export async function routeOrForge(kind: TaskKind, task: string, available: Set<HarnessId>, config: KaizenConfig, forced?: Partial<Profile>, x: RouteExtras = {}): Promise<Profile> {
  if (x.forgeHint && !forced?.harness && config.forge !== false) {
    const { profile, agent } = await forge({ task, kind, available, role: x.forgeHint.role, instructions: x.forgeHint.instructions });
    x.onForge?.(agent);
    return { ...profile, ...stripUndefined(forced ?? {}) };
  }
  try {
    const agents = x.agents ?? (await loadProfiles(config).catch(() => undefined));
    return route(kind, available, config, forced, x.fuel, agents, x.learn, specialty(task));
  } catch (err) {
    if (!(err instanceof NoHarnessError) || config.forge === false) throw err;
    const { profile, agent } = await forge({ task, kind, available, noHarness: true, design: x.design });
    x.onForge?.(agent);
    return { ...profile, ...stripUndefined(forced ?? {}) };
  }
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}
