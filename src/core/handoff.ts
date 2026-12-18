import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { kaizenDir } from './config.js';
import { capture } from './exec.js';
import { tokensOf, when } from './ledger.js';
import { ignoreInKaizen } from './log.js';
import type { RunRecord } from './types.js';

/**
 * The default handoff: when a plan or a lone run finishes (done or stopped), Ellery writes a short
 * Markdown note to .kaizen/handoffs/<date>-<id>.md and .kaizen/handoffs/latest.md, in the shape of
 * skills/kaizen-handoff (Changed, Verified, Left, Risks). Any agent or person can pick the work up
 * from it, and every new part sees the latest one next to the project notes. `"handoff": false` in
 * .kaizen/config.json turns it off.
 */

export const handoffsDir = (repo: string) => join(kaizenDir(repo), 'handoffs');
export const latestHandoffFile = (repo: string) => join(handoffsDir(repo), 'latest.md');

/** The parts of a plan the handoff reads; a structural subset of PlanRecord, so this file needs no orchestrate import. */
export interface HandoffPlan {
  id: string;
  request: string;
  text: string;
  status: string;
  stopped?: string;
  waiting?: boolean;
  waitUntil?: number;
  drafts?: number;
  usage?: { costUsd?: number; inputTokens?: number; outputTokens?: number };
  limitTokens?: number;
  subtasks: Array<{
    id: string;
    title: string;
    status: string;
    files?: string[];
    note?: string;
    summary?: string;
    branch?: string;
    runId?: string;
    diff?: { files: number; insertions: number; deletions: number };
    profile?: { harness: string };
    check?: { passed: boolean; reason: string };
    attempts?: Array<{ verified?: boolean }>;
  }>;
}

const one = (s: string | undefined, n: number) => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/** The agent's own "Left" lines from its handoff, if it wrote them. */
function leftFrom(summary: string | undefined): string | undefined {
  const m = summary?.match(/\*\*Left\*\*\s*[—–:-]\s*([^\n]+(?:\n(?!\*\*)[^\n]+)*)/i);
  const left = m?.[1]?.trim();
  return left && !/^(?:none|nothing|n\/a)\b/i.test(left) ? one(left, 240) : undefined;
}

/**
 * A plan's handoff in Markdown. `files` maps a part's id to the files its branch changed (from git;
 * the planned focus files are used when it is not given). `verify` is the repo's check command.
 */
export function planHandoff(plan: HandoffPlan, o: { files?: Map<string, string[]>; verify?: string; now?: number } = {}): string {
  const now = o.now ?? Date.now();
  const parts = plan.subtasks;
  const passed = parts.filter((s) => s.status === 'passed' || s.status === 'kept');
  const open = parts.filter((s) => !['passed', 'kept', 'dropped'].includes(s.status));
  const state = plan.stopped ? `stopped: ${one(plan.stopped, 200)}` : plan.waiting ? `waiting: every agent is out of usage${plan.waitUntil ? ` until ${when(plan.waitUntil, now)}` : ''}` : `${passed.length} of ${parts.length} parts passed`;
  const lines = [
    `# Handoff · ${plan.id}`,
    '',
    `${new Date(now).toISOString().slice(0, 16).replace('T', ' ')} UTC · ${state}`,
    '',
    `**Asked** — ${one(plan.request, 400)}`,
    `**Plan** — ${one(plan.text, 300)}`,
    '',
    '**Changed**',
  ];
  if (!passed.length) lines.push('- nothing passed yet');
  for (const s of passed) {
    const files = o.files?.get(s.id) ?? s.files ?? [];
    const diff = s.diff ? ` (+${s.diff.insertions}/-${s.diff.deletions} in ${s.diff.files} file${s.diff.files === 1 ? '' : 's'})` : '';
    lines.push(`- ${s.title} · ${s.profile?.harness ?? '?'}${diff}${s.branch ? ` · branch \`${s.branch}\`` : ''}`);
    if (files.length) lines.push(`  files: ${files.slice(0, 12).join(', ')}${files.length > 12 ? `, … ${files.length - 12} more` : ''}`);
    if (s.summary) lines.push(`  ${one(s.summary.split('\n').find((l) => l.trim()) ?? '', 200)}`);
  }
  lines.push('', '**Verified**');
  const verified = passed.filter((s) => s.attempts?.at(-1)?.verified);
  const reviewed = passed.filter((s) => s.check?.passed);
  if (o.verify) lines.push(`- \`${o.verify}\`: passed in ${verified.length} of ${passed.length} passed part${passed.length === 1 ? '' : 's'}`);
  else lines.push('- no verify command is set (.kaizen/config.json "verify"): parts were not tested by Ellery');
  if (reviewed.length) lines.push(`- ${reviewed.length} part${reviewed.length === 1 ? '' : 's'} checked by a reviewer from another vendor`);
  lines.push('', '**Left**');
  if (!open.length && !passed.some((s) => leftFrom(s.summary))) lines.push('- nothing in this plan');
  for (const s of open) lines.push(`- ${s.title} · ${s.status}${s.note ? `: ${one(s.note, 200)}` : ''}`);
  for (const s of passed) {
    const left = leftFrom(s.summary);
    if (left) lines.push(`- from "${s.title}": ${left}`);
  }
  if (plan.status === 'done' && passed.length) lines.push(`- not merged yet: \`ellery keep ${plan.id}\` or \`ellery drop ${plan.id}\``);
  const risks: string[] = [];
  for (const s of parts) if (s.check && !s.check.passed) risks.push(`review of "${s.title}": ${one(s.check.reason, 200)}`);
  if (plan.drafts) risks.push(`${plan.drafts} draft${plan.drafts === 1 ? '' : 's'} wait for your approval`);
  const tok = tokensOf(plan.usage);
  if (plan.limitTokens && tok >= plan.limitTokens * 0.8) risks.push(`token budget: ${tok.toLocaleString('en-US')} of ${plan.limitTokens.toLocaleString('en-US')} used`);
  lines.push('', '**Risks**', ...(risks.length ? risks.map((r) => `- ${r}`) : ['- none known']));
  return lines.join('\n') + '\n';
}

/** A lone run's handoff (a run outside a plan). */
export function runHandoff(run: RunRecord, now = Date.now()): string {
  const state = run.limitHit ? `stopped at the ${run.limitHit.harness} usage limit` : run.status;
  const lines = [
    `# Handoff · ${run.id}`,
    '',
    `${new Date(now).toISOString().slice(0, 16).replace('T', ' ')} UTC · ${run.kind} via ${run.profile.harness} · ${state}`,
    '',
    `**Asked** — ${one(run.task, 400)}`,
    '',
    '**Changed**',
    run.diff ? `- +${run.diff.insertions}/-${run.diff.deletions} in ${run.diff.files} file${run.diff.files === 1 ? '' : 's'}${run.branch ? ` · branch \`${run.branch}\`` : ''}` : '- nothing recorded',
    ...(run.summary ? [`  ${one(run.summary.split('\n').find((l) => l.trim()) ?? '', 200)}`] : []),
    '',
    '**Verified**',
    run.verify ? `- \`${run.verify.command}\`: ${run.verify.passed ? 'passed' : `failed (exit ${run.verify.exitCode})`}` : '- not tested by Ellery',
    '',
    '**Left**',
    ...(run.status === 'passed' && !leftFrom(run.summary) ? ['- nothing'] : []),
    ...(run.limitHit ? [`- unfinished: the agent hit its usage limit; its work is on \`${run.branch ?? 'its branch'}\``] : []),
    ...(run.unfinished ? ['- the agent says work is left to do'] : []),
    ...(leftFrom(run.summary) ? [`- ${leftFrom(run.summary)}`] : []),
    ...(run.status === 'passed' && run.branch ? [`- not merged yet: \`ellery keep ${run.id}\` or \`ellery drop ${run.id}\``] : []),
    ...(run.status !== 'passed' && !run.limitHit && !run.unfinished ? [`- the run ${run.status}${run.blocked ? `: ${one(run.blocked, 200)}` : ''}`] : []),
  ];
  return lines.join('\n') + '\n';
}

/** Files a branch changed since it left HEAD; empty when git cannot say. */
export async function changedFiles(repo: string, branch: string): Promise<string[]> {
  const r = await capture('git', ['diff', '--name-only', `HEAD...${branch}`], { cwd: repo }).catch(() => undefined);
  return r?.code === 0 ? r.stdout.split('\n').map((l) => l.trim()).filter(Boolean) : [];
}

/** Write the handoff as <date>-<id>.md and latest.md. Returns the dated file's path. Never throws. */
export async function writeHandoff(repo: string, id: string, markdown: string, now = Date.now()): Promise<string | undefined> {
  try {
    await mkdir(handoffsDir(repo), { recursive: true });
    // Local notes (they quote the request): kept out of git like the rest of .kaizen's scratch.
    await ignoreInKaizen(repo, 'handoffs/');
    const file = join(handoffsDir(repo), `${new Date(now).toISOString().slice(0, 10)}-${id.replace(/[^\w.-]/g, '_')}.md`);
    await writeFile(file, markdown);
    await writeFile(latestHandoffFile(repo), markdown);
    return file;
  } catch {
    return undefined; // a handoff is a courtesy: never fail the plan over it
  }
}

/** The latest handoff, whitespace folded and trimmed to `max` characters, for a new part's prompt. */
export async function latestHandoff(repo: string, max = 800): Promise<string> {
  const file = latestHandoffFile(repo);
  if (!existsSync(file)) return '';
  const text = (await readFile(file, 'utf8').catch(() => '')).replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
