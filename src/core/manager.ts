import type { Backend, Backends, Turn } from './chat.js';
import { ollamaBackend, ollamaModel, opencodeBackend } from './chat.js';
import { which } from './exec.js';
import { countBrain } from './tokens.js';
import { exclusions, modelExcluded } from './exclude.js';
import { backendFor, resolveModel } from './providers.js';
import type { KaizenConfig } from './config.js';
import { KAI_PERSONA } from './persona.js';
import { withVoice } from './voice.js';
import type { HarnessId, TaskKind } from './types.js';

/**
 * The manager: the part of Noctis that talks with the person, works out what they mean, asks
 * only the questions that matter, and turns the request into precise subtasks for the agents
 * whose strengths fit. It never writes code itself. Today its brain is the strongest model you
 * are signed in to; `manager.model` points it at a local or hosted model (Lloyd) instead.
 */

export interface Question {
  q: string;
  options: string[];
}

export interface Subtask {
  id: string;
  title: string;
  kind: TaskKind;
  harness?: HarnessId;
  prompt: string;
  skills?: string[];
  /** Skills (or `mcp:<server>`) the agent lacks; Noctis installs them before the part runs (gaps.ts). */
  needs?: string[];
  files?: string[];
  dependsOn?: string[];
  /** A linked Noctis node to run this part on; absent means this machine. */
  node?: string;
  /** "task": not code (email, research, documents…). Runs in a scratch folder and is checked by review.
   *  "device": a machine's own apps and desktop (on "node", or here); every change there is a draft unless that device trusts the app. */
  job?: 'code' | 'task' | 'device';
  /** Connectors this part may use, each behind the gate (acting tools become drafts). */
  connectors?: string[];
  /** No agent here is a specialist for this part: Noctis builds a makeshift one with this role. */
  forge?: { role: string; instructions?: string };
  /** The part's "done" contract: 3 to 10 plain-language checks the person sees in the plan and the reviewer grades. */
  done?: string[];
}

/** A check Kai added beyond the request ("Extra: …"). It is graded and shown, and never fails a part. */
export const isExtra = (check: string): boolean => /^extra\s*:/i.test(check.trim());

/**
 * The "done" contract every part carries. Kai writes specific checks; when it gave none (or too
 * few), these generic ones make sure the reviewer still has something concrete to grade.
 */
export function doneChecks(s: Pick<Subtask, 'done' | 'job' | 'prompt'>): string[] {
  const all = (s.done ?? []).filter(Boolean);
  const own = all.filter((c) => !isExtra(c));
  if (own.length >= 3) return all.slice(0, 10);
  const base = s.job === 'task' || s.job === 'device'
    ? ['Everything the task asks for is there', 'No placeholders, made-up facts or wrong recipients', 'Anything that acts on the world is left as a draft for the person']
    : ['The change does what the task asks, with nothing left as a stub or TODO', 'Tests were not weakened or deleted to make them pass', 'Nothing outside the task was changed'];
  return [...[...own, ...base.filter((b) => !own.includes(b))].slice(0, 3), ...all.filter(isExtra)].slice(0, 10);
}

interface Notes {
  remember?: string[];
  /** Notes that turned out wrong or stale: matched against existing bullets and removed. */
  forget?: string[];
}

export type Decision =
  | ({ action: 'reply'; text: string } & Notes)
  | ({ action: 'ask'; text: string; questions: Question[] } & Notes)
  | ({ action: 'plan'; text: string; subtasks: Subtask[] } & Notes);

export interface ManagerContext {
  /** Harnesses Noctis can drive right now. */
  available: HarnessId[];
  /** summarizeCapabilities() output. */
  capabilities: string;
  /** .kaizen/project.md */
  memory: string;
  /** Tasks need a git repository; without one the manager only talks. */
  inRepo: boolean;
  /** Most parts one plan may have (config manager.maxParts, default 5). */
  maxParts?: number;
  /** The manager's voice (persona.ts); Kai by default. */
  persona?: string;
  /** Linked Noctis nodes that answered, and what each can do. */
  nodes?: { names: string[]; text: string };
  /** gaugeLine() per agent: how much of each one's usage limit is left. Sent with the message, not the system prompt. */
  fuel?: string;
  /** routingHistory(): each agent's verified record and the most similar past parts. Sent with the message. */
  record?: string;
  /** Connectors (MCP servers behind the gate) parts may use: summarizeConnectors() output. */
  connectors?: { names: string[]; text: string };
}

/** Agents Noctis can hand gated connectors to (Hermes and plain CLI or API agents get no MCP servers). */
export const MCP_AGENTS = (available: HarnessId[]) => available.filter((h) => !['hermes'].includes(h));

const KINDS: TaskKind[] = ['plan', 'implement', 'debug', 'mechanical', 'review', 'explain'];
export const MAX_SUBTASKS = 5;
const partsCap = (ctx: Pick<ManagerContext, 'maxParts'>) => Math.max(1, Math.min(ctx.maxParts ?? MAX_SUBTASKS, 12));

/**
 * The system prompt holds only what rarely changes (role, agents, rules), so it is byte-identical
 * across turns and the provider's prompt cache can reuse it. Project notes travel with the message.
 */
const READ_ONLY_RULE = 'Parts of kind plan, review and explain are read-only: the agent can read code and answer in its handoff, but cannot write a file, run the app or run most commands. When a review has to write its findings to a file or look at the running app, make it kind "implement" and say in its prompt not to change the code.';

export function managerSystem(ctx: Omit<ManagerContext, 'memory'>): string {
  return `${ctx.persona ?? KAI_PERSONA}
Role: you are the manager inside Noctis. You understand what the person means, ask what matters, push back when there is a better way, and turn the work into precise prompts for the agents.
Agents you can use now (${ctx.available.join(', ') || 'none'}):
${ctx.capabilities || '- none installed'}
${ctx.nodes?.names.length ? `Linked machines (Noctis nodes) that can take parts with their own agents and logins:\n${ctx.nodes.text}\nTo run a part there, add "node":"<name>" to it; leave it out to run here. Use a node when it has an agent or tool this machine lacks, must stay running, or the work suits that platform. When where to run is a real trade-off the person has not settled (cost, privacy, speed), ask, with "here" and the node as options.\n` : ''}${ctx.connectors?.names.length ? `Connectors parts can use (MCP servers behind Noctis's gate):\n${ctx.connectors.text}\nTo let a part use one, add "connectors":["<name>"]. Reading through a connector works at once. Anything that acts on the world (send, post, reply, create, delete, pay) does not happen: it becomes a draft the person approves later, so plan for drafts and tell the person they will approve them. ${MCP_AGENTS(ctx.available).length ? `Give connector parts to ${MCP_AGENTS(ctx.available).join(', ')}.` : 'No connected agent can handle a connector part.'}\n` : ''}${ctx.inRepo ? '' : 'There is no git repository open, so you cannot plan work: reply or ask only.\n'}
Answer every turn with ONE JSON object and nothing else:
{"action":"reply","text":"..."} for conversation, explanations, or when nothing needs doing.
{"action":"ask","text":"short lead-in","questions":[{"q":"...","options":["best option","other"]}]} when a wrong guess would waste real work (scope, behaviour, design taste, stack, which files), or when you see a better approach than the one asked for: then make the better approach option a and say why in the lead-in. At most 3 questions, 2-4 options each, your recommendation first. Never ask what the project notes, the repo or a sensible default answers.
{"action":"plan","text":"one or two warm sentences: what will happen and any assumption you made","subtasks":[{"id":"a","title":"...","kind":"${KINDS.join('|')}","harness":"${ctx.available.join('|') || 'claude'}","prompt":"...","job":"code|task|device","done":["..."],"skills":[],"needs":[],"files":[],"dependsOn":[]${ctx.connectors?.names.length ? ',"connectors":[]' : ''}}]}
If no agent's strengths fit a part (say, data analysis, design, translation, a niche tool), add "forge":{"role":"a <specialist>","instructions":"how that specialist works, two sentences"} and leave harness out: Noctis builds a makeshift specialist on the best engine here.
Plan rules: ${READ_ONLY_RULE} One subtask is often right; at most ${partsCap(ctx)}. Each part is verified alone in its own checkout, so a part whose tests or checks exercise another part's code (tests for a feature, docs examples that are run) must dependsOn that part, never run beside it. Split only where parts can run at the same time, or need different agents, machines or kinds of job. A chain of steps that each need the one before is ONE part with ordered steps (handoffs lose context), so mark every dependsOn honestly. Give each to the agent whose strengths fit; if the person names an agent, use it; reviews go to a different vendor than the work. Parallel subtasks never touch the same files; if B needs A's code, B dependsOn A. Each prompt stands alone for an agent that never saw this chat: goal, files, constraints, done-when, in precise engineering terms, short. Give every part "done": 3 to 10 checks in plain language the person understands, each one observable and specific to this part (a page, a behaviour, a file, a number), never "works well" or "code is clean". A reviewer from another company grades the result against exactly these checks, and the person sees them in the plan. Checks come from the request. One you add beyond it (a comparison with outside data, a second tool, a stricter number) starts with "Extra: " and never fails the part; at most 2 per part, and the prompt must not demand it as a condition of being done. Parts run in a sandbox without open internet, so never require a website or download the request did not name. Only list skills from that agent's installed list or the "any agent" line. When a part clearly needs a skill its agent lacks (another agent has it, or it is a well-known skill), put its name in "needs" (an MCP server as "mcp:<name>"): Noctis installs it into that agent before the part runs, asking the person when the source is not vetted. Use needs rarely: each agent works best with about 20 skills. "job" is "code" for changes to this repository (verified by its tests) and "task" for everything else: email, research, writing, files, summaries (checked by a review, in a scratch folder). "device" is for work in a machine's own apps and desktop (open an app or a file, type, click, run a Shortcut or PowerShell, screenshots): set "node" to a machine whose computer use and apps fit, or leave it out for this one, and name the files the person mentioned in "files". Every change on a device waits for the person's approval as a draft unless that device trusts the app, so say so. "Agent fuel now" in the message says how much of each agent's usage limit is left: never give work to an agent that is out, avoid low ones unless only they fit, and when that changes who does the work, say so in the plan text.
Any action may add "remember":["a durable fact about the project or the person's preferences"] and "forget":["a project note that is wrong or out of date, quoted"].
When the person answers your questions (often with option numbers), act on the answers; do not ask again.`;
}

export function managerPrompt(message: string, history: Turn[], memory: string, voice = false, fuel?: string, record?: string): string {
  // Fuel and the record change turn to turn, so they travel with the message and the system prompt stays cacheable.
  return withVoice(`Project notes:\n${memory.slice(0, 3000) || '(none yet)'}\n\n${fuel ? `Agent fuel now:\n${fuel}\n\n` : ''}${record ? `${record.slice(0, 2500)}\n\n` : ''}${conversation(message, history)}`, voice);
}

export function conversation(message: string, history: Turn[]): string {
  const recent = history.slice(-8).map((t) => `${t.role === 'user' ? 'Person' : 'Kai'}: ${t.text.slice(0, 1200)}`);
  return [...recent, `Person: ${message}`].join('\n');
}

/** First balanced {...} in a model reply, ignoring code fences and chatter around it. */
export function extractJson(text: string): unknown {
  const s = text.replace(/```(?:json)?/g, '');
  const start = s.indexOf('{');
  if (start < 0) return undefined;
  let depth = 0;
  let inStr = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (c === '\\') i++;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) {
      try {
        return JSON.parse(s.slice(start, i + 1));
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

const str = (v: unknown, max = 4000): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const strs = (v: unknown, max = 20): string[] => (Array.isArray(v) ? v.map((x) => str(x, 300)).filter(Boolean).slice(0, max) : []);

/**
 * Safe subtasks from model output. Unknown harnesses are dropped (the router picks) and
 * dependencies may only point at earlier subtasks or at `existing` ids, so there are no cycles.
 */
export function parseSubtasks(list: unknown, available: HarnessId[], max: number, existing: string[] = [], nodes: string[] = [], connectors: string[] = []): Subtask[] {
  const seen = new Set<string>(existing);
  const subtasks: Subtask[] = [];
  for (const [i, s] of (Array.isArray(list) ? (list as any[]) : []).slice(0, max).entries()) {
    const prompt = str(s?.prompt);
    if (!prompt) continue;
    let id = str(s?.id, 24).replace(/[^\w-]/g, '') || String.fromCharCode(97 + i);
    while (seen.has(id)) id += '_';
    const node = nodes.includes(s?.node) ? String(s.node) : undefined;
    // A part on a node may use an agent only that node has; the node's router checks it.
    const harness = available.includes(s?.harness) || (node && typeof s?.harness === 'string' && /^[a-z]+$/.test(s.harness)) ? (s.harness as HarnessId) : undefined;
    const kind = KINDS.includes(s?.kind) ? (s.kind as TaskKind) : 'implement';
    const dependsOn = strs(s?.dependsOn).filter((d) => seen.has(d));
    // Only connectors that exist; a part that uses one is a task unless the model said it changes code.
    const uses = [...new Set(strs(s?.connectors, 8).filter((c) => connectors.includes(c)))];
    const job = s?.job === 'device' ? 'device' : s?.job === 'task' || (uses.length && s?.job !== 'code') ? 'task' : undefined;
    const needs = [...new Set(strs(s?.needs, 4).filter((n) => /^(mcp:)?[a-z0-9][\w.-]{0,63}$/.test(n)))];
    const role = str(s?.forge?.role, 120);
    const forge = role && !node ? { role, ...(str(s?.forge?.instructions, 600) ? { instructions: str(s.forge.instructions, 600) } : {}) } : undefined;
    subtasks.push({
      id, title: str(s?.title, 120) || prompt.slice(0, 60), kind, done: doneChecks({ done: strs(s?.done, 10).map((c) => c.slice(0, 200)), job, prompt }), harness: forge ? undefined : harness, prompt, ...(forge ? { forge } : {}), skills: strs(s?.skills, 8), files: strs(s?.files, 30), dependsOn,
      ...(needs.length ? { needs } : {}),
      ...(node ? { node } : {}), ...(job ? { job } : {}), ...(uses.length ? { connectors: uses } : {}),
    });
    seen.add(id);
  }
  return subtasks;
}

/** "Installing frontend-design for codex first." — the plan says what it adds before work starts. */
export function needsLine(subtasks: Pick<Subtask, 'needs' | 'harness'>[]): string {
  const by = new Map<string, Set<string>>();
  for (const s of subtasks) for (const n of s.needs ?? []) {
    const who = s.harness ?? 'its agent';
    by.set(who, (by.get(who) ?? new Set()).add(n.startsWith('mcp:') ? `the ${n.slice(4)} MCP server` : n));
  }
  if (!by.size) return '';
  const list = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : xs[0]!);
  return `Installing ${[...by].map(([who, ns]) => `${list([...ns])} for ${who}`).join('; ')} first (I'll ask before anything from an unvetted source).`;
}

/**
 * Turn whatever the model said into a safe Decision. Anything unparseable becomes a plain reply
 * so the person always sees an answer.
 */
export function parseDecision(raw: string, ctx: Pick<ManagerContext, 'available' | 'inRepo' | 'maxParts' | 'nodes' | 'connectors'>): Decision {
  const j = extractJson(raw) as Record<string, any> | undefined;
  const fallback: Decision = { action: 'reply', text: raw.trim() || 'Sorry, I lost my train of thought. Could you say that again?' };
  if (!j || typeof j !== 'object') return fallback;
  const remember = strs(j.remember, 5);
  const forget = strs(j.forget, 5);
  const extra = { ...(remember.length ? { remember } : {}), ...(forget.length ? { forget } : {}) };
  const text = str(j.text);
  if (j.action === 'ask') {
    const questions = (Array.isArray(j.questions) ? j.questions : [])
      .map((q: any): Question => ({ q: str(q?.q ?? q?.question, 400), options: strs(q?.options, 4) }))
      .filter((q: Question) => q.q)
      .slice(0, 3);
    if (questions.length) return { action: 'ask', text, questions, ...extra };
  }
  if (j.action === 'plan' && ctx.inRepo) {
    const subtasks = parseSubtasks(j.subtasks, ctx.available, partsCap(ctx), [], ctx.nodes?.names ?? [], ctx.connectors?.names ?? []);
    if (subtasks.length) {
      const said = text || `Working on it in ${subtasks.length} part${subtasks.length > 1 ? 's' : ''}.`;
      const gaps = needsLine(subtasks);
      return { action: 'plan', text: gaps ? `${said}\n${gaps}` : said, subtasks, ...extra };
    }
  }
  if (j.action === 'reply' && text) return { action: 'reply', text, ...extra };
  return text ? { action: 'reply', text, ...extra } : fallback;
}

export async function decide(message: string, history: Turn[], ctx: ManagerContext, brain: Backend, signal?: AbortSignal, voice = false): Promise<Decision & { raw: string; prompt: string }> {
  const prompt = managerPrompt(message, history, ctx.memory, voice, ctx.fuel, ctx.record);
  const raw = await brain.ask(prompt, { system: managerSystem(ctx), tier: 'top', signal });
  return { ...parseDecision(raw, ctx), raw, prompt };
}

// ---------- recovering from a failed part ----------

export type Recovery =
  | { action: 'retry'; prompt: string; harness?: HarnessId; node?: string | null; after?: string[]; note: string }
  | { action: 'add'; subtasks: Subtask[]; note: string }
  | { action: 'give_up'; note: string };

export function recoverySystem(available: HarnessId[], capabilities: string): string {
  return `You are Kai, the manager in Noctis. One part of your plan failed: the agent stopped or Noctis's own verify command failed.
Agents: ${available.join(', ')}
${capabilities}
Decide what a good engineering manager would do, and answer with ONE JSON object:
{"action":"retry","prompt":"a revised, self-contained prompt that fixes the cause","harness":"optional: a different agent if this one is the problem","node":"optional: a linked node to move it to, or \"here\" to bring it back to this machine","after":["optional: ids of parts that already passed; the retry starts from their work"],"note":"one sentence for the person"}
Use "after" when the part failed only because another part's work is not in its checkout yet: never add a part that redoes work another part already did.
{"action":"add","subtasks":[{"id":"...","title":"...","kind":"implement","prompt":"...","dependsOn":[]}],"note":"..."} when the failure shows missing work that a new part should do first; the failed part is then retried after them. ${READ_ONLY_RULE}
{"action":"give_up","note":"why, in plain words"} when retrying cannot help (the request is impossible, or needs the person).
Read the verify output: fix the cause, do not ask the agent to weaken or skip tests. The exception is a test that exists only for something the person never asked for (a check marked "Extra: ", or outside data the sandbox cannot reach): retry without that demand, say so in the note, and do not give up over it.`;
}

export function parseRecovery(raw: string, available: HarnessId[], existing: string[]): Recovery {
  const j = extractJson(raw) as Record<string, any> | undefined;
  const note = str(j?.note, 300);
  if (j?.action === 'retry' && str(j.prompt)) {
    const node = j.node === 'here' ? null : typeof j.node === 'string' && j.node ? j.node : undefined;
    const after = strs(j.after, 8).filter((id) => existing.includes(id));
    return { action: 'retry', prompt: str(j.prompt), harness: available.includes(j.harness) ? j.harness : undefined, ...(node !== undefined ? { node } : {}), ...(after.length ? { after } : {}), note: note || 'Trying again with a revised prompt.' };
  }
  if (j?.action === 'add') {
    const subtasks = parseSubtasks(j.subtasks, available, 3, existing);
    if (subtasks.length) return { action: 'add', subtasks, note: note || 'Adding the missing work first.' };
  }
  return { action: 'give_up', note: note || 'Could not find a way to fix this part.' };
}

export async function recover(failure: string, available: HarnessId[], capabilities: string, existing: string[], brain: Backend, signal?: AbortSignal): Promise<Recovery & { raw: string }> {
  const raw = await brain.ask(failure, { system: recoverySystem(available, capabilities), tier: 'top', signal });
  return { ...parseRecovery(raw, available, existing), raw };
}

/** Questions shown to the person: numbered so "1" or "2, but blue" is a full answer. */
export function formatQuestions(d: Extract<Decision, { action: 'ask' }>): string {
  const qs = d.questions.map((q, i) => `${d.questions.length > 1 ? `${i + 1}. ` : ''}${q.q}${q.options.length ? '\n' + q.options.map((o, j) => `   ${String.fromCharCode(97 + j)}) ${o}`).join('\n') : ''}`);
  return [d.text, ...qs].filter(Boolean).join('\n');
}

// ---------- questions from agents ----------

export type AgentAnswer = { answer: string } | { escalate: string };

export function agentQuestionSystem(memory: string): string {
  return `You are Kai, the manager in Noctis. An agent working on one subtask asks you a question.
Answer it yourself when the conversation, the plan or the project notes settle it, or when there is a sensible default the person would accept. Escalate only when the choice is really the person's: taste, scope, money, something irreversible, or a fact you cannot know.
Reply with ONE JSON object: {"answer":"precise instruction for the agent"} or {"escalate":"the question in plain words for the person, with 2-4 lettered options, best first"}.
Project notes:
${memory.slice(0, 2000) || '(none)'}`;
}

export function parseAgentAnswer(raw: string): AgentAnswer {
  const j = extractJson(raw) as Record<string, unknown> | undefined;
  if (j && typeof j.escalate === 'string' && j.escalate.trim()) return { escalate: j.escalate.trim() };
  if (j && typeof j.answer === 'string' && j.answer.trim()) return { answer: j.answer.trim() };
  return { answer: raw.trim() || 'No extra guidance: make the most conservative reasonable choice and state it in your handoff.' };
}

export async function answerAgent(question: string, context: string, memory: string, brain: Backend, signal?: AbortSignal): Promise<AgentAnswer> {
  const raw = await brain.ask(`${context}\n\nAgent's question: ${question}`, { system: agentQuestionSystem(memory), tier: 'strong', signal });
  return parseAgentAnswer(raw);
}

const TRANSLATE = `Rewrite the person's answer as one precise instruction for a coding agent. Keep every concrete detail; add nothing. Plain text only.`;

/** The person's answer, turned into something an agent can act on without guessing. */
export async function translateAnswer(question: string, answer: string, brain?: Backend, signal?: AbortSignal): Promise<string> {
  if (!brain || answer.trim().length > 400) return `The person answered: ${answer.trim()}`;
  try {
    const t = await brain.ask(`Question the person was asked:\n${question}\n\nTheir answer: ${answer}`, { system: TRANSLATE, tier: 'fast', signal });
    return t.trim() ? `${t.trim()}\n(The person's words: ${answer.trim()})` : `The person answered: ${answer.trim()}`;
  } catch {
    return `The person answered: ${answer.trim()}`;
  }
}

// ---------- the brain ----------

/** Kai's answers are JSON plans and short replies; this caps a model that rambles. */
const MAX_OUT = Number(process.env.ELLERY_MAX_OUT) || 6000;

/** An OpenAI-compatible chat endpoint (OpenRouter, vLLM, llama.cpp server, a Hugging Face endpoint): where a hosted Lloyd lives. Streams when someone is reading along. */
export function openAiBackend(baseUrl: string, model: string, apiKey?: string, extra: { label?: string; body?: Record<string, unknown> } = {}): Backend {
  const url = `${baseUrl.replace(/\/$/, '')}/chat/completions`;
  return {
    id: `openai:${model}`,
    label: extra.label ?? model,
    async ask(prompt, { system, signal, onDelta, onUsage }) {
      const res = await fetch(url, {
        method: 'POST',
        signal,
        headers: { 'content-type': 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
        // The system prompt goes first and stays the same between calls, so providers with prompt
        // caching (OpenRouter, DashScope, vLLM, OmniRoute) serve it from cache on every later turn.
        body: JSON.stringify({ model, messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }], temperature: 0.3, max_tokens: MAX_OUT, ...(onDelta ? { stream: true, stream_options: { include_usage: true } } : {}), ...extra.body }),
      });
      if (!res.ok) throw new Error(`${model} answered ${res.status}`);
      const strip = (t: string) => t.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
      if (!onDelta || !(res.headers.get('content-type') ?? '').includes('event-stream')) {
        const j = (await res.json()) as { choices?: Array<{ message?: { content?: string } }>; error?: { message?: string }; usage?: Parameters<typeof countBrain>[0] };
        if (j.error) throw new Error(`${model}: ${j.error.message ?? 'error'}`);
        const text = strip(j.choices?.[0]?.message?.content ?? '');
        onUsage?.(countBrain(j.usage, { in: system.length + prompt.length, out: text.length }));
        onDelta?.(text);
        return text;
      }
      let all = '';
      let sent = 0;
      let buf = '';
      let usage: Parameters<typeof countBrain>[0] | undefined;
      const dec = new TextDecoder();
      const line = (l: string) => {
        if (!l.startsWith('data:') || l.includes('[DONE]')) return;
        let j: any;
        try { j = JSON.parse(l.slice(5)); } catch { return; }
        if (j.error) throw new Error(`${model}: ${j.error.message ?? 'error'}`);
        if (j.usage) usage = j.usage;
        all += j.choices?.[0]?.delta?.content ?? '';
        // Thinking is not shown: hold back until a <think> block closes.
        const open = all.lastIndexOf('<think>');
        if (open >= 0 && all.indexOf('</think>', open) < 0) return;
        const shown = all.replace(/<think>[\s\S]*?<\/think>\s*/g, '');
        if (shown.length > sent && !/^<(t(h(i(n(k)?)?)?)?)?$/.test(shown)) { onDelta(shown.slice(sent)); sent = shown.length; }
      };
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        buf += dec.decode(chunk, { stream: true });
        let i: number;
        while ((i = buf.indexOf('\n')) >= 0) { line(buf.slice(0, i).trim()); buf = buf.slice(i + 1); }
      }
      if (buf) line(buf.trim());
      const text = strip(all);
      if (!text) throw new Error(`${model} returned nothing`);
      onUsage?.(countBrain(usage, { in: system.length + prompt.length, out: text.length }));
      return text;
    },
  };
}

/**
 * Which model manages. Config wins: `manager.endpoint` (+ `manager.apiKeyEnv`) for a hosted model,
 * or `manager.model` for a local Ollama model such as lloyd. Otherwise the strongest signed-in model.
 */
export async function managerBrain(b: Backends, config?: Pick<KaizenConfig, 'manager'>): Promise<Backend | undefined> {
  if (b.localBrain) return b.top ?? b.strong ?? b.fast;
  const m = config?.manager;
  if (m?.endpoint && m.model) return openAiBackend(m.endpoint, m.model, m.apiKeyEnv ? process.env[m.apiKeyEnv] : undefined);
  if (m?.model && modelExcluded(m.model, exclusions(process.cwd()))) return b.top ?? b.strong ?? b.fast;
  const direct = resolveModel(m?.model);
  if (direct) return backendFor(direct, openAiBackend);
  if (m?.model) {
    const local = await ollamaModel(m.model);
    if (local && local.replace(/:latest$/, '') === m.model.replace(/:latest$/, '')) return ollamaBackend(local);
    // provider/model (e.g. "opencode/deepseek-v4.1-flash-free", "openrouter/…"): think through OpenCode.
    const oc = m.model.includes('/') ? await which('opencode') : undefined;
    if (oc) return opencodeBackend(oc, m.model);
  }
  return b.top ?? b.strong ?? b.fast;
}
