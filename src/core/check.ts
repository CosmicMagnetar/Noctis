import { existsSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Backend } from './chat.js';
import type { VerifyResult } from './types.js';
import type { Draft } from './drafts.js';
import { extractJson, isExtra } from './manager.js';

/**
 * The check for a task job (not code): a model, ideally from another vendor than the worker, reads
 * the task, the agent's handoff, the files it produced and the drafts it queued, and says whether
 * the task is done. Weaker than tests, so it is always labelled "checked by review".
 */
export interface CheckVerdict {
  check: string;
  met: boolean;
  why?: string;
}

export interface ReviewResult {
  passed: boolean;
  reason: string;
  /** One verdict per "done" check, in the plan's order. */
  checks?: CheckVerdict[];
  /** false when the reviewer could not run or gave no verdict at all (an error, an empty or non-JSON reply). */
  ran?: false;
}

const DONE_ANSWER = `Answer with ONE JSON object and nothing else: {"checks":[{"check":"the check, copied","met":true|false,"why":"a few words of evidence"}],"passed":true|false,"reason":"one or two sentences: what is missing or wrong, or why it is complete"}
Grade every check you were given, in order. A check is met only when you can point at evidence in what you were shown; "probably" is not met. The work passes only when every check is met, leaving aside checks that start with "Extra: ": grade those too, but they never decide "passed".`;

export const REVIEW_SYSTEM = `You check work done by an AI agent for a person. You see the task, the agent's handoff, the files it produced (excerpts) and the drafts it queued (outbound actions that have NOT happened yet; the person approves them later, so a draft counts as done if it is complete and correct).
Judge only whether the task, as written, is done well enough to show the person. Be strict about missing parts, wrong recipients, placeholders, made-up facts and anything the task asked for that is absent. Do not judge style.
${DONE_ANSWER}`;

/**
 * The skeptical evaluator for code: a model from another vendor than the worker reads the diff
 * against the part's "done" checks after the tests passed. Tests stay the first gate; this catches
 * work that passes tests without doing what was asked (stubs, skipped cases, a feature left out).
 */
export const CODE_REVIEW_SYSTEM = `You are a skeptical reviewer from a different company than the AI agent that wrote this change. The repository's tests already passed; your job is to catch what tests miss: parts of the task left out, stubs or TODOs, hard-coded results, tests weakened or deleted to pass, changes outside the task, and anything that contradicts a check.
You see the task, its "done" checks, the agent's handoff and the diff. Judge the code against the checks only. Do not judge style or ask for extras.
The diff names every file that changed. A file it does not name was not changed, so a specification or test missing from it is untouched. Not being shown such a file is not a defect.
${DONE_ANSWER}`;

export async function workspaceDigest(dir: string | undefined, maxFiles = 12, maxChars = 6000): Promise<string> {
  if (!dir || !existsSync(dir)) return '(no files)';
  const out: string[] = [];
  let used = 0;
  const walk = async (d: string, rel: string, depth: number) => {
    for (const name of (await readdir(d)).sort()) {
      if (out.length >= maxFiles || used >= maxChars) return;
      if (name.startsWith('.')) continue;
      const p = join(d, name);
      const s = await stat(p);
      if (s.isDirectory()) {
        if (depth < 2) await walk(p, `${rel}${name}/`, depth + 1);
        continue;
      }
      const head = s.size > 200_000 ? '(large file)' : (await readFile(p, 'utf8').catch(() => '(binary)')).slice(0, 1500);
      const text = /\u0000/.test(head) ? '(binary)' : head;
      out.push(`--- ${rel}${name} (${s.size} bytes)\n${text}`);
      used += text.length;
    }
  };
  await walk(dir, '', 0);
  return out.length ? out.join('\n') : '(no files)';
}

const checklist = (done: string[] | undefined) => (done?.length ? done.map((c, i) => `${i + 1}. ${c}`).join('\n') : '1. The task, as written, is fully done.');

export function reviewPrompt(task: string, summary: string | undefined, files: string, drafts: Pick<Draft, 'id' | 'summary' | 'args'>[], done?: string[]): string {
  const ds = drafts.length
    ? drafts.map((d) => `- ${d.id}: ${d.summary}\n  ${JSON.stringify(d.args).slice(0, 800)}`).join('\n')
    : '(none)';
  return `Task:\n${task.slice(0, 4000)}\n\nDone checks:\n${checklist(done)}\n\nAgent's handoff:\n${summary?.slice(0, 2500) || '(none)'}\n\nFiles produced:\n${files}\n\nDrafts queued (not sent):\n${ds}`;
}

/** Tests from spec-tests.ts, put to the reviewer as evidence. */
function specNote({ code, result }: { code: string; result: VerifyResult }): string {
  if (result.passed) return '\n\nExtra tests, written from the task by someone who never saw this change, all pass. They may not cover everything.';
  return `\n\nExtra tests, written from the task by someone who never saw this change, FAILED. For each failure decide who is right by the task's own words. If the change breaks what the task says, the matching check is not met: name the requirement and the wrong result. If the test expects something the task does not say, ignore it.\nOutput:\n${result.tail.slice(-3000)}\n\nThe tests:\n${code.slice(0, 8000)}`;
}

/** The whole diff, or when it is too long, every file with only the biggest ones cut: a reviewer that never sees the main file fails good work. */
function fitDiff(diff: string, max: number): string {
  if (diff.length <= max) return diff;
  const files = diff.split(/^(?=diff --git )/m);
  // Smallest first, so what a small file leaves over goes to the bigger ones.
  const share = new Map<number, number>();
  let left = max;
  [...files.keys()].sort((a, b) => files[a]!.length - files[b]!.length).forEach((at, i) => {
    const size = Math.min(files[at]!.length, Math.floor(left / (files.length - i)));
    share.set(at, size);
    left -= size;
  });
  return files.map((f, i) => {
    const size = share.get(i)!;
    return size < f.length ? `${f.slice(0, size)}\n… (${f.length - size} of ${f.length} characters of this file's diff are not shown)\n` : f;
  }).join('');
}

/** `tested`: the tests passed, so what the reviewer cannot see is not held against the work. */
export function codeReviewPrompt(task: string, done: string[] | undefined, summary: string | undefined, diff: string, retried = false, maxDiff = 60_000, spec?: { code: string; result: VerifyResult }, tested = false): string {
  const d = fitDiff(diff, maxDiff);
  const cut = tested && diff.length > maxDiff ? '\n\nThis diff was too long to show in full. A part that is not shown is not a reason to fail a check: the tests passed with it in place. Fail a check only for a problem you can point at in what is shown.' : '';
  const attempts = retried ? '\n\nThis part took several attempts. The task above is what the last one was asked; the diff shows the work of all of them together, so grade the whole.' : '';
  return `Task:\n${task.slice(0, 4000)}${attempts}\n\nDone checks:\n${checklist(done)}\n\nAgent's handoff:\n${summary?.slice(0, 2000) || '(none)'}\n\nDiff:\n${d || '(no changes)'}${cut}${spec ? specNote(spec) : ''}`;
}

/**
 * Strict parse: anything that is not a clear pass is a fail, so a confused reviewer never waves work
 * through. With "done" checks the threshold is hard: one unmet or ungraded check fails the work,
 * whatever the reviewer's overall verdict says. Kai's own "Extra: " checks are graded and never fail it.
 */
export function parseReview(raw: string, done?: string[]): ReviewResult {
  const j = extractJson(raw) as { passed?: unknown; reason?: unknown; checks?: unknown } | undefined;
  if (!j || typeof j !== 'object') return { passed: false, reason: 'The reviewer gave no verdict.', ran: false };
  const reason = typeof j?.reason === 'string' && j.reason.trim() ? j.reason.trim().slice(0, 400) : 'The reviewer gave no clear verdict.';
  const given = Array.isArray(j?.checks) ? (j!.checks as any[]) : [];
  if (!done?.length) {
    const checks = given.filter((c) => typeof c?.check === 'string').slice(0, 10).map((c): CheckVerdict => ({ check: String(c.check).slice(0, 200), met: c.met === true, ...(typeof c.why === 'string' ? { why: c.why.slice(0, 200) } : {}) }));
    return { passed: j?.passed === true && checks.every((c) => c.met), reason, ...(checks.length ? { checks } : {}) };
  }
  // Match by position first (the reviewer was told to keep the order), then by text.
  const checks = done.map((check, i): CheckVerdict => {
    const g = given[i]?.check === check || typeof given[i]?.check !== 'string' ? given[i] : given.find((x) => x?.check === check) ?? given[i];
    return { check, met: g?.met === true, ...(typeof g?.why === 'string' && g.why.trim() ? { why: g.why.trim().slice(0, 200) } : g ? {} : { why: 'not graded' }) };
  });
  const missed = checks.filter((c) => !c.met && !isExtra(c.check));
  const passed = j?.passed === true && missed.length === 0;
  const why = !passed && missed.length && j?.passed === true ? `Not met: ${missed.map((c) => c.check).join('; ').slice(0, 300)}` : reason;
  return { passed, reason: why, checks };
}

async function grade(judge: Backend, system: string, prompt: string, done: string[] | undefined, signal?: AbortSignal, light = false): Promise<ReviewResult> {
  try {
    return parseReview(await judge.ask(prompt, { system, tier: 'strong', signal, ...(light ? { light } : {}) }), done);
  } catch {
    return { passed: false, reason: 'Open Settings to connect a review model.', ran: false };
  }
}

export async function reviewTask(judge: Backend, input: { task: string; done?: string[]; summary?: string; workspace?: string; drafts: Pick<Draft, 'id' | 'summary' | 'args'>[] }, signal?: AbortSignal): Promise<ReviewResult> {
  return grade(judge, REVIEW_SYSTEM, reviewPrompt(input.task, input.summary, await workspaceDigest(input.workspace), input.drafts, input.done), input.done, signal);
}

/** `tested`: the repo's tests passed, so this is a second gate and a lighter, cheaper read is enough. */
export async function reviewCode(judge: Backend, input: { task: string; done?: string[]; summary?: string; diff: string; retried?: boolean; tested?: boolean; spec?: { code: string; result: VerifyResult } }, signal?: AbortSignal): Promise<ReviewResult> {
  return grade(judge, CODE_REVIEW_SYSTEM, codeReviewPrompt(input.task, input.done, input.summary, input.diff, input.retried, undefined, input.spec, input.tested), input.done, signal, input.tested);
}

/** Which company made a harness or a manager backend; undefined when it depends on the model (OpenCode, Hermes, local). */
export function vendorOf(id: string | undefined): string | undefined {
  const h = (id ?? '').split(':')[0]!.toLowerCase();
  if (h === 'claude') return 'anthropic';
  if (h === 'codex') return 'openai';
  if (h === 'xai') return 'xai';
  if (h === 'gemini') return 'google';
  if (h === 'qwen') return 'alibaba';
  return undefined;
}

/**
 * The reviewer for a part: one from another vendor than the worker when there is one, so the two
 * do not share blind spots. Returns undefined only when no backend exists at all.
 */
export function pickJudge(worker: string, ...candidates: (Backend | undefined)[]): Backend | undefined {
  const all = candidates.filter((b): b is Backend => Boolean(b));
  const w = vendorOf(worker);
  return all.find((b) => vendorOf(b.id) && vendorOf(b.id) !== w) ?? all[0];
}
