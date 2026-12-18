import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parallelLimit, startGuard } from '../src/core/guard.js';
import { handoffsDir, latestHandoff, planHandoff, runHandoff, writeHandoff, type HandoffPlan } from '../src/core/handoff.js';
import { budgetState, gauge, tokensOf, type LedgerEntry } from '../src/core/ledger.js';
import { detectLimit, handoffLimit, parseReset, unfinished, zonedTime } from '../src/core/limits.js';
import { subtaskPrompt } from '../src/core/orchestrate.js';
import { budgetLine, panelSections } from '../src/cli/tui.js';
import type { RunRecord } from '../src/core/types.js';

const H = 3_600_000;
const GB = 1024 ** 3;
// 26 Nov 2026, 12:00 UTC: every expectation below is in UTC or a named zone, so the machine's zone does not matter.
const NOW = Date.UTC(2026, 10, 26, 12, 0);

// ---- plan usage limits: real output lines ----

test('detectLimit: limit lines from Claude Code, Codex, OpenCode/OpenRouter and Hermes', () => {
  const lines = [
    "You've hit your limit · resets 3pm (America/New_York)", // Claude Code 2.x
    "5-hour limit reached ∙ resets 10pm (UTC)",
    'Opus weekly limit reached ∙ resets Dec 1, 9am (Europe/London)',
    'Claude AI usage limit reached|1795102800', // older Claude Code
    "You've hit your usage limit. Upgrade to Pro (https://openai.com/chatgpt/pricing) or try again in 4 days 1 hour 4 minutes.", // Codex
    "You've hit your usage limit. Upgrade to Plus to continue using Codex, or try again at Sep 13th, 2027 7:29 PM.",
    '{"type":"error","error":{"name":"APIError","data":{"message":"Rate limit exceeded: free-models-per-day. Add 10 credits to unlock 1000 free model requests per day"}}}', // OpenCode on OpenRouter
    'API call failed after 3 retries: HTTP 402: This request requires more credits, or fewer max_tokens. You requested up to 4096 tokens, but can only afford 1000.', // Hermes on OpenRouter
    'Your credit balance is too low to access the Anthropic API.',
    'Error: 429 You exceeded your current quota, please check your plan and billing details.',
  ];
  for (const l of lines) assert.ok(detectLimit(l, NOW), l);
});

test('detectLimit: code, diffs and ordinary errors about limits are not a limit hit', () => {
  const not = [
    "throw new Error('usage limit reached');",
    '  if (msg.includes("usage_limit_exceeded")) return true;',
    "+    assert.ok(detectLimit(\"You've hit your usage limit\"));",
    '// Claude Code prints "5-hour limit reached" when the window is full',
    'rate limited, retrying in 3s',
    'HTTP 429: Too Many Requests (per-minute rate limit)',
    'TypeError: cannot read limit of undefined',
    'const LIMIT = /usage limit reached/i;',
  ];
  for (const l of not) assert.equal(detectLimit(l, NOW), undefined, l);
  // A limit line among code lines is still found, and it is the line reported.
  const hit = detectLimit("const x = 'usage limit reached';\nClaude AI usage limit reached|1795102800", NOW)!;
  assert.equal(hit.text, 'Claude AI usage limit reached|1795102800');
});

test('parseReset: the zone the message names, not the machine\'s', () => {
  // 3pm New York on 26 Nov (EST, UTC-5) is 20:00 UTC.
  assert.equal(detectLimit("You've hit your limit · resets 3pm (America/New_York)", NOW)!.resetsAt, Date.UTC(2026, 10, 26, 20, 0));
  // 10:30pm Kolkata (UTC+5:30) is 17:00 UTC, still ahead of noon UTC.
  assert.equal(parseReset('resets 10:30pm (Asia/Calcutta)', NOW), Date.UTC(2026, 10, 26, 17, 0));
  // 10am UTC already passed at noon: tomorrow.
  assert.equal(parseReset('resets 10am (UTC)', NOW), Date.UTC(2026, 10, 27, 10, 0));
  // A date: 9am London on 1 Dec (GMT).
  assert.equal(parseReset('resets Dec 1, 9am (Europe/London)', NOW), Date.UTC(2026, 11, 1, 9, 0));
  // Across a daylight-saving change: 9am New York on 1 Jul is EDT, UTC-4.
  assert.equal(zonedTime({ y: 2027, mo: 6, d: 1, h: 9, mi: 0 }, 'America/New_York'), Date.UTC(2027, 6, 1, 13, 0));
  // An unknown zone falls back to local time instead of failing.
  assert.ok(parseReset('resets 3pm (Mars/Olympus)', NOW));
});

test('parseReset: Codex "try again at/in", epoch and seconds forms; bare numbers are not times', () => {
  assert.equal(parseReset('or try again in 4 days 1 hour 4 minutes.', NOW), NOW + ((4 * 24 + 1) * 60 + 4) * 60_000);
  assert.equal(parseReset('try again in 2h 10m', NOW), NOW + 130 * 60_000);
  const at = new Date(parseReset('or try again at Sep 13th, 2027 7:29 PM.', NOW)!);
  assert.deepEqual([at.getFullYear(), at.getMonth(), at.getDate(), at.getHours(), at.getMinutes()], [2027, 8, 13, 19, 29]);
  const pm = new Date(parseReset('try again at 3:45 PM', NOW)!);
  assert.deepEqual([pm.getHours(), pm.getMinutes()], [15, 45]);
  assert.ok(pm.getTime() > NOW && pm.getTime() <= NOW + 24 * H, 'the next 3:45 PM');
  assert.equal(parseReset('"resets_in_seconds": 600', NOW), NOW + 600_000);
  assert.equal(parseReset('{"resets_at": 1795102800}', NOW), 1795102800_000);
  assert.equal(parseReset('resets at 2026-11-28T10:00:00Z', NOW), Date.UTC(2026, 10, 28, 10, 0));
  assert.equal(parseReset('resets 5', NOW), undefined);
  assert.equal(parseReset('resets 13pm', NOW), undefined);
  // "in 2 minutes" that is not about trying again is not a reset.
  assert.equal(parseReset('Usage limit reached. Wrote 3 tests in 2 minutes.', NOW), undefined);
  // "tomorrow" is the next day even when the hour is still ahead today.
  assert.equal(parseReset('resets tomorrow at 1pm (UTC)', NOW), Date.UTC(2026, 10, 27, 13, 0));
});

test('handoffLimit: only the agent saying it stopped counts, not a summary about rate-limit code', () => {
  assert.ok(handoffLimit('Your usage limit was reached, so I stopped partway. The foundation is **not finished**.', NOW));
  assert.ok(handoffLimit('I hit my usage limit before the tests; the parser is done.', NOW));
  assert.ok(handoffLimit('The weekly limit was hit.\nI had to stop before wiring the UI.', NOW));
  assert.equal(handoffLimit('Added handling for the usage limit reached error in api.ts.', NOW), undefined);
  assert.equal(handoffLimit('Fixed a bug where the usage limit was reached and the CLI stopped responding.', NOW), undefined);
  assert.equal(handoffLimit("- `if (usage limit was reached) stopped = true` in run.ts", NOW), undefined);
});

test('unfinished: a list of work left, not an empty "Left" section', () => {
  assert.ok(unfinished('Built the schema.\n\n**Left to do:**\n- tests\n- docs'));
  assert.ok(unfinished('## Remaining\n- the mock'));
  assert.ok(unfinished('**Changed** — a.ts\n**Left** — the settings page is not wired yet'));
  assert.ok(unfinished('Not done yet:\n- x'));
  assert.equal(unfinished('Left to do: none'), false);
  assert.equal(unfinished('**Changed** — a.ts\n**Verified** — npm test passed\n**Left** — nothing\n**Lesson** — none'), false);
  assert.equal(unfinished('## Remaining\n- none\n\nAll tests pass.'), false);
  assert.equal(unfinished('Left the file as is, it was fine.'), false);
  assert.equal(unfinished('Done. Everything left to do in the issue is now handled.'), false);
});

test('unfinished: an agent that says it stopped before finishing', () => {
  assert.ok(unfinished("I stopped this part without finishing it. Bash commands were denied automatically and I have no Write tool."));
  assert.ok(unfinished('I had to stop before finishing the review.'));
  assert.equal(unfinished('I fixed the job that stopped without finishing when the queue was empty.'), false);
  assert.equal(unfinished('The server now stops without finishing open requests.'), false);
});

// ---- the fuel ledger: out until the reset ----

test('gauge: a limit hit stays out until its reset, without one for an hour, and a later run clears it', () => {
  const hit: LedgerEntry = { t: NOW, harness: 'claude', kind: 'limit', resetsAt: NOW + 5 * H, text: '5-hour limit reached' };
  assert.equal(gauge('claude', [hit], { now: NOW + 4 * H }).state, 'out');
  assert.notEqual(gauge('claude', [hit], { now: NOW + 5 * H + 1 }).state, 'out');
  const noReset: LedgerEntry = { ...hit, resetsAt: undefined };
  assert.equal(gauge('claude', [noReset], { now: NOW + 0.5 * H }).state, 'out');
  assert.notEqual(gauge('claude', [noReset], { now: NOW + 1.5 * H }).state, 'out');
  const sameRun: LedgerEntry = { t: NOW, harness: 'claude', kind: 'run', usage: { inputTokens: 10 } };
  assert.equal(gauge('claude', [sameRun, hit], { now: NOW + H }).state, 'out', 'the run that hit the limit does not clear it');
  const later: LedgerEntry = { t: NOW + H, harness: 'claude', kind: 'run', usage: { inputTokens: 10 } };
  assert.notEqual(gauge('claude', [sameRun, hit, later], { now: NOW + 2 * H }).state, 'out', 'a later run means the agent works again');
});

// ---- memory and parallel limits ----

test('parallelLimit: hand-edited values do not break the scheduler', () => {
  assert.equal(parallelLimit(4, 8 * GB), 4);
  assert.equal(parallelLimit('4' as never, 8 * GB), 4);
  assert.equal(parallelLimit(2.7, 8 * GB), 2);
  assert.equal(parallelLimit(0, 8 * GB), 2, 'zero means the machine decides');
  assert.equal(parallelLimit(Number.NaN, 8 * GB), 2);
  assert.equal(parallelLimit('lots' as never, 8 * GB), 2);
  assert.equal(parallelLimit(99, 8 * GB), 16);
});

test('guard: critical memory pauses at most once per two readings, never the last part', async () => {
  let free = 0.2 * GB;
  let critical = 0;
  const g = startGuard({ intervalMs: 10, total: 8 * GB, free: async () => free, onCritical: () => critical++ });
  await new Promise((r) => setTimeout(r, 70));
  assert.equal(g.pressure, 'critical');
  assert.equal(g.allowed(4, 0), true, 'one part always runs');
  assert.equal(g.allowed(4, 1), false);
  const seen = critical;
  assert.ok(seen >= 1 && seen <= 4, `paused ${seen} times in about 7 readings`);
  free = 4 * GB;
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(g.pressure, 'ok');
  assert.equal(critical, seen, 'no pause once memory is back');
  assert.equal(g.allowed(4, 3), true);
  g.close();
});

// ---- token budget ----

test('token budget: tokens as the ledger counts them; warn at 80%, out at 100%', () => {
  assert.equal(tokensOf({ inputTokens: 100, outputTokens: 50, cachedTokens: 9000 }), 150, 'cached reads are not counted');
  assert.equal(budgetState(79, 100), 'ok');
  assert.equal(budgetState(80, 100), 'warn');
  assert.equal(budgetState(100, 100), 'out');
  assert.equal(budgetState(1e9, undefined), 'ok', 'no budget, no limit');
  assert.equal(budgetLine({ used: 160_000, limit: 200_000 }), '! plan budget 160k of 200k (80%)');
  assert.equal(budgetLine({ used: 210_000, limit: 200_000 }), '✗ plan budget 210k of 200k (105%)');
  const tokens = panelSections({ fuel: [], spent: {}, budget: { used: 1000, limit: 10_000 } }).find((s) => s.title.startsWith('Tokens'))!;
  assert.ok(tokens.lines.includes('plan budget 1k of 10k (10%)'));
});

// ---- the default handoff ----

const plan: HandoffPlan = {
  id: 'plan-abc', request: 'add a settings page with a dark mode toggle', text: 'Two parts.', status: 'done',
  usage: { inputTokens: 900, outputTokens: 100 }, limitTokens: 1000,
  subtasks: [
    { id: 'a', title: 'Settings page', status: 'passed', branch: 'kaizen/r1', profile: { harness: 'claude' }, diff: { files: 2, insertions: 40, deletions: 3 }, summary: '**Changed** — settings.tsx\n**Left** — the toggle has no test yet', attempts: [{ verified: true }] },
    { id: 'b', title: 'Dark mode', status: 'error', note: 'every agent that can do this is out of usage', profile: { harness: 'codex' } },
  ],
};

test('planHandoff: what was asked, changed, verified and left, in the kaizen-handoff shape', () => {
  const md = planHandoff(plan, { files: new Map([['a', ['src/settings.tsx', 'src/nav.ts']]]), verify: 'npm test', now: NOW });
  assert.match(md, /^# Handoff · plan-abc/);
  assert.match(md, /\*\*Asked\*\* — add a settings page/);
  assert.match(md, /- Settings page · claude \(\+40\/-3 in 2 files\) · branch `kaizen\/r1`/);
  assert.match(md, /files: src\/settings\.tsx, src\/nav\.ts/);
  assert.match(md, /`npm test`: passed in 1 of 1 passed part/);
  assert.match(md, /- Dark mode · error: every agent that can do this is out of usage/);
  assert.match(md, /from "Settings page": the toggle has no test yet/);
  assert.match(md, /ellery keep plan-abc/);
  assert.match(md, /token budget: 1,000 of 1,000 used/);
});

test('runHandoff: a lone run that stopped at its limit says where its work is', () => {
  const run = { id: 'r9', task: 'fix the parser', kind: 'implement', profile: { harness: 'claude' }, repo: '/x', cwd: '/x', branch: 'kaizen/r9', startedAt: '', status: 'failed', limitHit: { harness: 'claude', at: NOW, text: 'limit' } } as RunRecord;
  const md = runHandoff(run, NOW);
  assert.match(md, /stopped at the claude usage limit/);
  assert.match(md, /its work is on `kaizen\/r9`/);
});

test('writeHandoff and latestHandoff: dated file plus latest.md, git-ignored, trimmed for the prompt', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'kz-handoff-'));
  const md = planHandoff(plan, { now: NOW });
  const file = await writeHandoff(repo, plan.id, md, NOW);
  assert.equal(file, join(handoffsDir(repo), '2026-11-26-plan-abc.md'));
  assert.equal(readFileSync(join(handoffsDir(repo), 'latest.md'), 'utf8'), md);
  assert.match(readFileSync(join(repo, '.kaizen', '.gitignore'), 'utf8'), /^handoffs\/$/m);
  const short = await latestHandoff(repo, 120);
  assert.equal(short.length, 120);
  assert.ok(short.endsWith('…') && !short.includes('\n'));
  assert.equal(await latestHandoff(mkdtempSync(join(tmpdir(), 'kz-none-'))), '');
  // Every new part sees it next to the project notes.
  const p = subtaskPrompt({ id: 'x', title: 'X', kind: 'implement', prompt: 'do x' }, { request: 'r', text: 't', subtasks: [] }, 'Stack: TS', short);
  assert.match(p, /- Project notes: Stack: TS\n- Last handoff in this repo \(earlier work, for context; this part's task comes first\): # Handoff · plan-abc/);
  assert.doesNotMatch(subtaskPrompt({ id: 'x', title: 'X', kind: 'implement', prompt: 'do x' }, { request: 'r', text: 't', subtasks: [] }, 'notes'), /Last handoff/);
});
