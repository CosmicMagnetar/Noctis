import { addAbortListener } from 'node:events';
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { kaizenHome } from './ledger.js';
import { wilson } from './learn.js';
import { TIERS, type Tier } from './tiers.js';
import type { TaskKind } from './types.js';

/**
 * The adaptive harness: a small (usually local) model takes each cheap decision first, and a bigger
 * one is asked only when that pays off.
 *
 *  - Difficulty by rules sends work the small model is known to fail on straight to a bigger rung.
 *  - On the small rungs the model votes (self-consistency): k samples, early-stopped once the
 *    majority is settled. Agreement is the confidence; token log-probabilities break ties when the
 *    server reports them (llama-server does).
 *  - A low confidence, an answer outside the allowed set, or a failed check moves up one rung.
 *  - Budget and latency limits stop the climb and keep the best answer so far, saying why.
 *  - Every decision is logged. When a bigger rung answers, the smaller rung's answer gets a free
 *    label (right if they agree); a small share of accepted answers is audited the same way so the
 *    labels are not only from hard cases. Thresholds are learned from that history: per decision kind
 *    and rung, the lowest confidence whose accepted answers are right at least `target` of the time
 *    (95% Wilson lower bound), so a small model's answers are trusted exactly as far as they have earned.
 */

export interface Usage { inputTokens: number; outputTokens: number }

export interface Completion {
  text: string;
  usage: Usage;
  ms: number;
  /** Mean log-probability of the generated tokens, when the server reports it. */
  meanLogprob?: number;
  /** What the provider says it charged (OpenRouter reports this); otherwise priced from the rung. */
  costUsd?: number;
}

export interface Msg { role: 'system' | 'user' | 'assistant'; content: string }

export interface CompleteRequest { messages: Msg[]; temperature: number; maxTokens: number; json?: boolean; logprobs?: boolean; signal?: AbortSignal }

/** One rung of the ladder: a model and what it costs. */
export interface Rung {
  id: string;
  /** USD per million tokens; 0 for a local model. */
  price: { input: number; output: number };
  local?: boolean;
  complete(req: CompleteRequest): Promise<Completion>;
}

export type DecisionKind = string;

export interface Decision {
  kind: DecisionKind;
  messages: Msg[];
  /** Turn raw text into a canonical answer, or undefined if it is not a valid one. */
  normalize(text: string): string | undefined;
  /** An independent check on a candidate answer (tests, a schema, a rule). False moves up a rung. */
  verify?(answer: string): boolean | Promise<boolean>;
  /** From rules (tiers.ts). 'hard' starts above the smallest rung when the policy says so. */
  difficulty?: Tier;
  maxTokens?: number;
  /** One format correction on the first model before escalating a malformed answer. */
  formatRetry?: Msg[];
  fallback?: string;
  disagreesWithRules?(answer: string): boolean;
}

export interface Policy {
  /** Votes per small-rung decision (odd numbers avoid ties). 1 turns voting off. */
  votes: number;
  /** Sampling temperature for votes; a single answer uses 0. */
  voteTemperature: number;
  /** Confidence needed to accept on a rung when nothing has been learned yet. */
  threshold: number;
  /** Accuracy the learned threshold must guarantee (95% lower bound). */
  target: number;
  /** Labelled decisions per kind and rung before a learned threshold replaces the default. */
  minHistory: number;
  /** Share of accepted small-rung answers also sent up, only to label them. */
  auditRate: number;
  /** Hard work skips this many rungs from the bottom. */
  hardSkip: number;
  /** Estimated spend ceiling, using prompt length and the maximum output before each call. */
  maxCostUsd?: number;
  maxLatencyMs?: number;
  /** Ask for token log-probabilities (llama-server and OpenAI support it). */
  logprobs: boolean;
}

export const DEFAULT_POLICY: Policy = { votes: 3, voteTemperature: 0.7, threshold: 0.66, target: 0.9, minHistory: 20, auditRate: 0.1, hardSkip: 1, logprobs: true };

export interface Step {
  rung: string;
  answer?: string;
  confidence: number;
  votes: Array<string | undefined>;
  calls: number;
  costUsd: number;
  ms: number;
  verified?: boolean;
  /** Why this rung did not settle it. */
  escalated?: 'low confidence' | 'invalid answer' | 'failed check' | 'error';
  error?: string;
}

export interface Outcome {
  kind: DecisionKind;
  answer?: string;
  rung?: string;
  confidence: number;
  steps: Step[];
  costUsd: number;
  ms: number;
  calls: number;
  /** Set when a limit, not confidence, ended the climb. */
  limited?: 'budget' | 'latency';
  /** Started above the bottom rung because the work is hard. */
  skipped?: number;
}

/** One labelled small-rung answer, for learning thresholds. */
export interface Record_ { at: string; kind: DecisionKind; rung: string; confidence: number; correct: boolean; source: 'escalation' | 'audit' | 'check'; /** The rules' difficulty tier, when the decision had one. */ tier?: Tier }

export interface Thresholds { [kindAtRung: string]: number }

/** Thresholds are kept per decision kind and rung, and also per difficulty tier: a small model can be trusted on light work and not on hard. */
const key = (kind: string, rung: string, tier?: Tier) => `${kind}${tier ? `/${tier}` : ''}@${rung}`;

export function costOf(r: Pick<Rung, 'price'>, u: Usage): number {
  return (u.inputTokens * r.price.input + u.outputTokens * r.price.output) / 1e6;
}

/** Majority answer and how many of the votes cast agree with it. Invalid votes count against it. */
export function tally(votes: Array<string | undefined>): { answer?: string; agree: number } {
  const counts = new Map<string, number>();
  for (const v of votes) if (v !== undefined) counts.set(v, (counts.get(v) ?? 0) + 1);
  let answer: string | undefined;
  let agree = 0;
  for (const [a, n] of counts) if (n > agree) { answer = a; agree = n; }
  return { answer, agree };
}

/** Confidence from votes and, when known, log-probabilities: agreement, nudged by how sure the tokens were. */
export function confidence(agree: number, cast: number, meanLogprob?: number): number {
  if (!agree || !cast) return 0;
  const agreement = agree / cast;
  if (meanLogprob === undefined || !Number.isFinite(meanLogprob)) return agreement;
  const p = Math.exp(Math.min(0, meanLogprob));
  // One vote: the token probability is all there is. Several: it only breaks ties at the margin.
  return cast === 1 ? p : agreement * (0.85 + 0.15 * p);
}

/** Lowest threshold whose accepted answers are right at least `target` of the time (Wilson 95% lower bound). Undefined until there is enough history. */
export function learnThreshold(records: Array<Pick<Record_, 'confidence' | 'correct'>>, target: number, minHistory: number): number | undefined {
  if (records.length < minHistory) return undefined;
  const cuts = [...new Set(records.map((r) => Math.floor(r.confidence * 1000) / 1000))].sort((a, b) => a - b);
  let strictest: { t: number; hi: number } | undefined;
  for (const t of cuts) {
    const kept = records.filter((r) => r.confidence >= t - 1e-9);
    if (kept.length < Math.min(minHistory, 10)) break;
    const [lo, hi] = wilson(kept.filter((r) => r.correct).length, kept.length);
    if (lo >= target) return t;
    strictest = { t, hi };
  }
  // Shown to be worse than the target even at its most sure: never accept on this rung.
  if (!strictest || strictest.hi < target) return 1.01;
  // Not proven either way: accept only its surest answers, and keep auditing them until it is.
  return strictest.t;
}

export function learnThresholds(records: Record_[], policy: Pick<Policy, 'target' | 'minHistory'>): Thresholds {
  const groups = new Map<string, Record_[]>();
  const add = (k: string, r: Record_) => groups.set(k, [...(groups.get(k) ?? []), r]);
  for (const r of records) {
    add(key(r.kind, r.rung), r);
    if (r.tier) add(key(r.kind, r.rung, r.tier), r);
  }
  const out: Thresholds = {};
  for (const [k, rs] of groups) {
    const t = learnThreshold(rs, policy.target, policy.minHistory);
    if (t !== undefined) out[k] = t;
  }
  return out;
}

export const historyFile = () => join(kaizenHome(), 'cascade.jsonl');

export async function loadHistory(file = historyFile()): Promise<Record_[]> {
  const text = await readFile(file, 'utf8').catch(() => '');
  return text.split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as Record_]; } catch { return []; } });
}

export async function saveRecords(records: Record_[], file = historyFile()): Promise<void> {
  if (!records.length) return;
  await mkdir(dirname(file), { recursive: true });
  await appendFile(file, records.map((r) => JSON.stringify(r)).join('\n') + '\n');
}

export interface CascadeOptions {
  policy?: Partial<Policy>;
  thresholds?: Thresholds;
  /** Use the rules directly when the CLI has no explicitly selected bigger model. */
  escalateRuleDisagreement?: boolean;
  /** Random numbers for audits; seeded in tests and benchmarks. */
  random?: () => number;
  /** Called with labelled records as they appear (the CLI appends them to history). */
  onRecords?: (r: Record_[]) => void;
  signal?: AbortSignal;
}

async function bounded<T>(run: () => Promise<T> | T, signal?: AbortSignal): Promise<T> {
  if (!signal) return run();
  signal.throwIfAborted();
  let listener: ReturnType<typeof addAbortListener> | undefined;
  try {
    return await Promise.race([
      new Promise<never>((_, reject) => { listener = addAbortListener(signal, () => reject(signal.reason)); }),
      run(),
    ]);
  } finally {
    listener?.[Symbol.dispose]();
  }
}

async function attempt(rung: Rung, d: Decision, temperature: number, logprobs: boolean, signal?: AbortSignal, json = false): Promise<{ vote?: string; c: Completion }> {
  const c = await bounded(() => rung.complete({ messages: d.messages, temperature, maxTokens: d.maxTokens ?? 64, logprobs, signal, json }), signal);
  return { vote: d.normalize(c.text), c };
}

/**
 * Settle one decision on the ladder (cheapest rung first). Returns the answer with a full trace;
 * never throws for a model error (it moves up, or reports no answer at the top).
 */
export async function decide(d: Decision, ladder: Rung[], o: CascadeOptions = {}): Promise<Outcome> {
  const p = { ...DEFAULT_POLICY, ...o.policy };
  const random = o.random ?? Math.random;
  const t0 = Date.now();
  const steps: Step[] = [];
  const out: Outcome = { kind: d.kind, confidence: 0, steps, costUsd: 0, ms: 0, calls: 0 };
  const deadline = p.maxLatencyMs === undefined ? undefined : AbortSignal.timeout(p.maxLatencyMs);
  const signal = deadline && o.signal ? AbortSignal.any([deadline, o.signal]) : deadline ?? o.signal;
  const canCall = (rung: Rung, spent: number, request = d) => {
    if (deadline?.aborted || (p.maxLatencyMs !== undefined && Date.now() - t0 >= p.maxLatencyMs)) out.limited = 'latency';
    else if (p.maxCostUsd !== undefined && spent + guessCost(rung, request) > p.maxCostUsd) out.limited = 'budget';
    return !out.limited && !signal?.aborted;
  };
  const skip = d.difficulty === 'hard' ? Math.min(p.hardSkip, Math.max(0, ladder.length - 1)) : 0;
  if (skip) out.skipped = skip;
  let best: Step | undefined;
  const pending: Array<{ step: Step; rung: string }> = [];
  const records: Record_[] = [];

  let retriedFormat = false;
  for (let i = skip; i < ladder.length; i++) {
    const rung = ladder[i]!;
    const top = i === ladder.length - 1;
    const k = top ? 1 : Math.max(1, p.votes);
    const threshold = o.thresholds?.[key(d.kind, rung.id, d.difficulty)] ?? o.thresholds?.[key(d.kind, rung.id)] ?? p.threshold;
    const step: Step = { rung: rung.id, confidence: 0, votes: [], calls: 0, costUsd: 0, ms: 0 };
    const s0 = Date.now();
    let logprobSum = 0;
    let logprobCount = 0;
    let meanLogprob: number | undefined;
    const sample = async (request: Decision, retry = false) => {
      const { vote, c } = await attempt(rung, request, k === 1 || retry ? 0 : p.voteTemperature, p.logprobs && !retry, signal, retry);
      step.calls++;
      step.costUsd += c.costUsd ?? costOf(rung, c.usage);
      if (c.meanLogprob !== undefined) {
        logprobSum += c.meanLogprob;
        meanLogprob = logprobSum / ++logprobCount;
      }
      return vote;
    };
    try {
      // Votes one at a time, stopping once the outcome cannot change.
      for (let v = 0; v < k; v++) {
        if (!canCall(rung, out.costUsd + step.costUsd)) break;
        let vote = await sample(d);
        if (vote === undefined && i === 0 && rung.local !== false && d.formatRetry && !retriedFormat) {
          const retry = { ...d, messages: d.formatRetry };
          if (canCall(rung, out.costUsd + step.costUsd, retry)) {
            retriedFormat = true;
            vote = await sample(retry, true);
          }
        }
        step.votes.push(vote);
        if (vote === undefined && d.formatRetry) break;
        // Stop once the majority is locked and already confident enough, or once no remaining votes could get there.
        const { agree } = tally(step.votes);
        const cast = step.votes.length;
        const left = k - cast;
        if ((agree > k / 2 && confidence(agree, cast, meanLogprob) >= threshold) || (agree + left) / k < threshold) break;
      }
    } catch (err) {
      step.error = (err as Error).message;
      step.escalated = 'error';
    }
    step.ms = Date.now() - s0;
    const { answer, agree } = tally(step.votes);
    // Agreement among the votes actually cast: 2-0 after an early stop is unanimous, 2-1 is not.
    // Keeping the two apart is what lets the learner tell a reliable rung from a lucky one.
    if (!step.calls && (out.limited || signal?.aborted) && !step.error) break;
    step.confidence = confidence(agree, step.votes.length, meanLogprob);
    step.answer = answer;
    steps.push(step);
    out.calls += step.calls;
    out.costUsd += step.costUsd;

    const ruleDisagreement = answer !== undefined && i === 0 && rung.local !== false && d.disagreesWithRules?.(answer);
    if (!step.escalated) {
      if (answer === undefined) step.escalated = 'invalid answer';
      else if (ruleDisagreement) {
        step.confidence = 0;
        step.escalated = 'low confidence';
      } else {
        try {
          if (d.verify) step.verified = await bounded(() => d.verify!(answer), signal);
          if (step.verified === false) step.escalated = 'failed check';
          else if (!top && (out.limited || step.confidence < threshold)) step.escalated = 'low confidence';
        } catch (err) {
          step.error = (err as Error).message;
          step.escalated = 'error';
        }
      }
    }
    // Answers that reached a bigger rung are labelled by it.
    if (answer !== undefined && !step.escalated) {
      for (const q of pending) records.push({ at: new Date().toISOString(), kind: d.kind, rung: q.rung, confidence: q.step.confidence, correct: q.step.answer === answer, source: 'escalation', ...(d.difficulty ? { tier: d.difficulty } : {}) });
      pending.length = 0;
    }
    if (step.answer !== undefined && step.verified !== undefined) {
      records.push({ at: new Date().toISOString(), kind: d.kind, rung: rung.id, confidence: step.confidence, correct: step.verified, source: 'check', ...(d.difficulty ? { tier: d.difficulty } : {}) });
    }

    if (step.answer !== undefined && !ruleDisagreement && (!d.verify || step.verified) && (!best || !step.escalated || (best.escalated && step.confidence >= best.confidence))) best = step;
    if (!step.escalated) {
      // Audit a few accepted small-rung answers so labels do not come only from the hard cases.
      if (!top && !d.verify && random() < p.auditRate) {
        const above = ladder[ladder.length - 1]!;
        if (p.maxCostUsd !== undefined && out.costUsd + guessCost(above, d) > p.maxCostUsd) break;
        if (signal?.aborted) break;
        try {
          const { vote, c } = await attempt(above, d, 0, false, signal);
          out.calls++;
          out.costUsd += c.costUsd ?? costOf(above, c.usage);
          if (vote !== undefined) records.push({ at: new Date().toISOString(), kind: d.kind, rung: rung.id, confidence: step.confidence, correct: vote === answer, source: 'audit', ...(d.difficulty ? { tier: d.difficulty } : {}) });
        } catch { /* an audit is optional */ }
      }
      break;
    }
    if (step.answer !== undefined && step.verified === undefined) pending.push({ step, rung: rung.id });
    if (top || out.limited || signal?.aborted || (ruleDisagreement && o.escalateRuleDisagreement === false)) break;
  }

  out.ms = Date.now() - t0;
  if (deadline?.aborted) out.limited = 'latency';
  if (best) { out.answer = best.answer; out.rung = best.rung; out.confidence = best.confidence; }
  if (out.answer === undefined && d.fallback !== undefined) {
    out.answer = d.fallback;
    out.rung = 'rules';
  }
  if (records.length) o.onRecords?.(records);
  return out;
}

/** Cost of one call on a rung we have not used yet in this decision: prompt length guessed at 4 characters a token. */
function guessCost(r: Rung, d: Decision): number {
  const input = Math.ceil(d.messages.reduce((a, m) => a + m.content.length, 0) / 4);
  return costOf(r, { inputTokens: input, outputTokens: d.maxTokens ?? 64 });
}

// ---- Rungs over OpenAI-compatible servers (llama-server, Ollama, OpenRouter, …) ----

export function openAiRung(o: { id?: string; url: string; model: string; apiKey?: string; price?: Rung['price']; local?: boolean; timeoutMs?: number }): Rung {
  const url = `${o.url.replace(/\/$/, '')}/chat/completions`;
  return {
    id: o.id ?? o.model,
    price: o.price ?? { input: 0, output: 0 },
    local: o.local,
    async complete(req) {
      const t0 = Date.now();
      const signal = AbortSignal.any([AbortSignal.timeout(o.timeoutMs ?? 120_000), ...(req.signal ? [req.signal] : [])]);
      const res = await fetch(url, {
        method: 'POST',
        signal,
        headers: { 'content-type': 'application/json', ...(o.apiKey ? { authorization: `Bearer ${o.apiKey}` } : {}) },
        body: JSON.stringify({
          model: o.model, messages: req.messages, temperature: req.temperature, max_tokens: req.maxTokens,
          ...(req.json ? { response_format: { type: 'json_object' } } : {}),
          ...(req.logprobs ? { logprobs: true } : {}),
          ...(o.apiKey ? { usage: { include: true } } : {}),
        }),
      });
      const text = await res.text();
      if (!res.ok) throw new Error(`${o.model} answered ${res.status}: ${text.slice(0, 160)}`);
      const j = JSON.parse(text) as any;
      const choice = j.choices?.[0];
      const content = String(choice?.message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
      const lps = (choice?.logprobs?.content ?? []).map((t: any) => Number(t.logprob)).filter((n: number) => Number.isFinite(n));
      return {
        text: content,
        usage: { inputTokens: j.usage?.prompt_tokens ?? 0, outputTokens: j.usage?.completion_tokens ?? 0 },
        ms: Date.now() - t0,
        ...(typeof j.usage?.cost === 'number' ? { costUsd: j.usage.cost } : {}),
        ...(lps.length ? { meanLogprob: lps.reduce((a: number, b: number) => a + b, 0) / lps.length } : {}),
      };
    },
  };
}

// ---- The decisions Ellery gives a small model ----

export const KINDS = ['review', 'debug', 'implement', 'mechanical', 'explain', 'plan'] as const;

const oneWord = (allowed: readonly string[]) => (text: string) => {
  const w = text.toLowerCase().replace(/[`*_"'.:!]/g, ' ').trim().split(/\s+/)[0] ?? '';
  return allowed.includes(w) ? w : undefined;
};

/** What kind of task this is (the router's input). */
export function classifyDecision(task: string, difficulty?: Tier, rules?: TaskKind): Decision {
  return {
    kind: 'classify',
    difficulty,
    fallback: rules,
    disagreesWithRules: rules && ((answer) => answer !== rules && (answer === 'explain' || rules === 'explain')),
    messages: [
      { role: 'system', content: `Classify the coding task as exactly one word: ${KINDS.join(', ')}. Reply with that word only.` },
      { role: 'user', content: task },
    ],
    normalize: oneWord(KINDS),
    maxTokens: 8,
  };
}

/** Whether a small local model can do the work reliably, or it needs a strong agent. */
export function routeDecision(task: string, difficulty?: Tier): Decision {
  return {
    kind: 'route',
    difficulty,
    messages: [
      { role: 'system', content: 'You route coding work. Answer "local" if a small model can do it reliably in one file, "cloud" if it needs a strong agent (several files, design, debugging something subtle). One word.' },
      { role: 'user', content: task },
    ],
    normalize: oneWord(['local', 'cloud']),
    maxTokens: 8,
  };
}

/** How hard the work is, as a tier. */
export function difficultyDecision(task: string, rules?: Tier): Decision {
  return {
    kind: 'difficulty',
    fallback: rules,
    disagreesWithRules: rules && ((answer) => {
      const delta = TIERS.indexOf(answer as Tier) - TIERS.indexOf(rules);
      // A one-tier underestimate of hard work can send it to an incapable model.
      return Math.abs(delta) > 1 || (rules === 'hard' && delta < 0);
    }),
    messages: [
      { role: 'system', content: 'Rate how hard this coding task is for an AI agent: light (a small, obvious change), medium (some investigation or a few files), hard (design, concurrency, security, many files). One word.' },
      { role: 'user', content: task },
    ],
    normalize: oneWord(['light', 'medium', 'hard']),
    maxTokens: 8,
  };
}

/** A short advisory plan, with equivalent formatting collapsed before voting. */
export function planDecision(task: string, difficulty: Tier): Decision {
  return {
    kind: 'plan',
    difficulty,
    messages: [
      { role: 'system', content: 'Propose one to three concise steps to complete and verify the coding task. Reply with a JSON array of step strings only.' },
      { role: 'user', content: task },
    ],
    formatRetry: [
      { role: 'system', content: 'Return exactly one JSON object with a "steps" key containing one to three short strings. Example: {"steps":["Make the requested change","Verify the result"]}. No prose or Markdown.' },
      { role: 'user', content: task },
    ],
    fallback: JSON.stringify(difficulty === 'hard'
      ? ['Inspect the relevant code and identify constraints.', task, 'Run targeted checks and review the result.']
      : [task, 'Review the result and run any applicable checks.']),
    normalize(text) {
      try {
        const parsed: unknown = JSON.parse(text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1'));
        const steps = parsed && typeof parsed === 'object' && 'steps' in parsed ? parsed.steps : parsed;
        if (!Array.isArray(steps) || steps.length < 1 || steps.length > 3) return undefined;
        if (!steps.every((step) => typeof step === 'string' && step.trim())) return undefined;
        return JSON.stringify(steps.map((step: string) => step.trim().replace(/\s+/g, ' ')));
      } catch {
        return undefined;
      }
    },
    maxTokens: 192,
  };
}
