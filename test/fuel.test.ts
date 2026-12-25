import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { parseClaudeLine } from '../src/adapters/claude.js';
import { parseCodexLine } from '../src/adapters/codex.js';
import { mergeUsage } from '../src/adapters/types.js';
import { DEFAULT_CONFIG, type KaizenConfig } from '../src/core/config.js';
import { gauge, gaugeLine, parseClaudeRateLimitInfo, parseCodexRateLimits, readLedger, recordRun, type LedgerEntry } from '../src/core/ledger.js';
import { detectLimit, handoffLimit, parseReset, unfinished } from '../src/core/limits.js';
import { managerPrompt } from '../src/core/manager.js';
import { decidePlan, orchestrate, planHeadline, planReport, resumable, seriousFindings, type OrchestraEvent } from '../src/core/orchestrate.js';
import { route, type FuelMap } from '../src/core/router.js';
import { fuelRow } from '../src/cli/fuel.js';

const FAKE_BIN = resolve(process.cwd(), 'test', 'fixtures', 'bin');
const H = 3_600_000;

// ---- limit messages ----

test('detectLimit: real Claude Code and Codex limit messages, not ordinary errors', () => {
  const now = new Date(2026, 10, 26, 12, 0).getTime();
  const weekly = detectLimit("You've hit your weekly limit · resets 10:30pm (Asia/Calcutta)", now)!;
  assert.ok(weekly);
  // 10:30pm in Kolkata (UTC+5:30), whatever this machine's zone is.
  const ist = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', hourCycle: 'h23', hour: 'numeric', minute: 'numeric' }).format(weekly.resetsAt!);
  assert.equal(ist, '22:30');
  assert.ok(weekly.resetsAt! > now && weekly.resetsAt! <= now + 24 * H);
  assert.ok(detectLimit("You've hit your usage limit. Upgrade to Pro or try again in 2h 10m.", now));
  assert.equal(detectLimit('You\'ve hit your usage limit. try again in 2h 10m', now)!.resetsAt, now + 130 * 60_000);
  assert.equal(detectLimit('Claude AI usage limit reached|1795102800', now)!.resetsAt, 1795102800_000);
  assert.ok(detectLimit('Error: insufficient_quota', now));
  // OpenRouter through OpenCode and Hermes, as seen live: the daily free cap resets at midnight UTC; no credits has no reset.
  const daily = detectLimit('429 Rate limit exceeded: free-models-per-day. Add 10 credits to unlock 1000 free model requests per day', now)!;
  const next = new Date(now);
  assert.equal(daily.resetsAt, Date.UTC(next.getUTCFullYear(), next.getUTCMonth(), next.getUTCDate() + 1));
  assert.equal(detectLimit('402 Insufficient credits. This account never purchased credits.', now)!.resetsAt, undefined);
  assert.equal(detectLimit('rate limited, retrying in 3s', now), undefined);
  assert.equal(detectLimit('TypeError: cannot read limit of undefined', now), undefined);
  assert.equal(detectLimit('', now), undefined);
});

test('parseReset: a clock time already past today means tomorrow; dates and bare numbers', () => {
  const now = new Date(2026, 10, 26, 23, 0).getTime();
  const r = new Date(parseReset('resets 3pm', now)!);
  assert.equal(r.getDate(), 27);
  assert.equal(r.getHours(), 15);
  const d = new Date(parseReset('resets Nov 28, 10am', now)!);
  assert.equal(d.getMonth(), 10);
  assert.equal(d.getDate(), 28);
  assert.equal(d.getHours(), 10);
  assert.equal(parseReset('resets 5', now), undefined);
});

// ---- parsers ----

test('Claude parser: rate_limit_event rejected is a limit hit; warning is a low window', () => {
  const resets = Math.floor(Date.now() / 1000) + 3600;
  const out = parseClaudeLine(JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: resets, rateLimitType: 'seven_day' } }));
  assert.equal(out.limitHit?.resetsAt, resets * 1000);
  assert.equal(out.usage?.rateLimits?.secondary?.status, 'out');
  const warn = parseClaudeLine(JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', resetsAt: resets, rateLimitType: 'five_hour', utilization: 0.9 } }));
  assert.equal(warn.limitHit, undefined);
  assert.equal(warn.usage?.rateLimits?.primary?.usedPct, 90);
  const result = parseClaudeLine(JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: "You've hit your 5-hour limit · resets 3pm" }));
  assert.ok(result.failed && result.limitHit);
  const fine = parseClaudeLine(JSON.stringify({ type: 'result', subtype: 'success', result: 'Done. The usage limit docs are updated.' }));
  assert.equal(fine.limitHit, undefined);
});

test('Codex parser: rate_limits windows and the usage-limit error', () => {
  const line = JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', rate_limits: { primary: { used_percent: 7, window_minutes: 300, resets_at: 1795704805 }, secondary: { used_percent: 45, window_minutes: 10080, resets_at: 1796008931 } } } });
  const p = parseCodexLine(line);
  assert.equal(p.usage?.rateLimits?.primary?.usedPct, 7);
  assert.equal(p.usage?.rateLimits?.secondary?.resetsAt, 1796008931_000);
  assert.deepEqual(parseCodexRateLimits(`garbage\n${line}\n`), p.usage?.rateLimits);
  const err = parseCodexLine(JSON.stringify({ type: 'error', message: "You've hit your usage limit. Try again in 3h." }));
  assert.ok(err.limitHit && err.failed);
  assert.equal(parseCodexLine(JSON.stringify({ type: 'error', message: 'stream disconnected' })).limitHit, undefined);
});

test('mergeUsage keeps limit windows when the final token totals arrive', () => {
  const a = mergeUsage(undefined, { rateLimits: { primary: { usedPct: 50 } } });
  const b = mergeUsage(a, { inputTokens: 10, outputTokens: 2, costUsd: 0.1 });
  assert.deepEqual(b, { inputTokens: 10, outputTokens: 2, costUsd: 0.1, rateLimits: { primary: { usedPct: 50 } } });
  assert.deepEqual(mergeUsage({ inputTokens: 1 }, undefined), { inputTokens: 1 });
});

test('Claude transcript probe: only a live rejected window counts', () => {
  const now = Date.now();
  const live = Math.floor(now / 1000) + 600;
  const text = `{"rate_limit_info":{"status":"rejected","resetsAt":${Math.floor(now / 1000) - 600},"rateLimitType":"five_hour"}}\n{"rate_limit_info":{"status":"rejected","resetsAt":${live},"overageStatus":"rejected","rateLimitType":"seven_day"}}`;
  assert.equal(parseClaudeRateLimitInfo(text, now)?.resetsAt, live * 1000);
  assert.equal(parseClaudeRateLimitInfo(text.split('\n')[0]!, now), undefined);
});

// ---- ledger ----

test('gauge: ok, low, out, reset expiry and spend windows', () => {
  const now = Date.now();
  const e: LedgerEntry[] = [
    { t: now - 6 * H, harness: 'codex', kind: 'run', usage: { costUsd: 1, inputTokens: 1000, outputTokens: 100 } },
    { t: now - 1 * H, harness: 'codex', kind: 'run', usage: { costUsd: 0.5, inputTokens: 500 } },
    { t: now - 1 * H, harness: 'codex', kind: 'window', primary: { usedPct: 91, windowMin: 300, resetsAt: now + H }, secondary: { usedPct: 40, windowMin: 10080, resetsAt: now + 50 * H } },
    { t: now - 2 * H, harness: 'claude', kind: 'limit', resetsAt: now + 2 * H, text: "You've hit your weekly limit" },
    { t: now - 9 * H, harness: 'opencode', kind: 'limit', resetsAt: now - H, text: 'usage limit reached' },
    { t: now - H, harness: 'hermes', kind: 'window', primary: { usedPct: 99, resetsAt: now - 1 } },
  ];
  const codex = gauge('codex', e, { now });
  assert.equal(codex.state, 'low');
  assert.equal(codex.usedPct, 91);
  assert.equal(codex.reason, '91% of 5h');
  assert.equal(codex.spent5h.runs, 1);
  assert.equal(codex.spent7d.costUsd, 1.5);
  assert.equal(gauge('codex', e, { now, lowPct: 95 }).state, 'ok');
  const claude = gauge('claude', e, { now });
  assert.equal(claude.state, 'out');
  assert.equal(claude.reason, 'weekly limit');
  assert.match(gaugeLine(claude, now), /^claude: out \(weekly limit, resets /);
  assert.equal(gauge('opencode', e, { now }).state, 'ok', 'a limit whose reset passed no longer counts');
  assert.equal(gauge('hermes', e, { now }).state, 'ok', 'a window that rolled over no longer counts');
  assert.equal(gauge('gemini', e, { now }).state, 'unknown');
  const hourOnly = gauge('x', [{ t: now - 10 * 60_000, harness: 'x', kind: 'limit', text: 'out of credits' }], { now });
  assert.equal(hourOnly.state, 'out');
  assert.equal(hourOnly.reason, 'out of credit');
  assert.match(fuelRow(claude), /claude\s+██████████ 100%  out/);
});

test('recordRun writes spend, windows and limit hits, and never secrets', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'kz-ledger-')), 'ledger.jsonl');
  await recordRun('claude', { inputTokens: 5, costUsd: 0.1, rateLimits: { primary: { status: 'out', resetsAt: Date.now() + H } } }, { at: Date.now(), text: 'limit' }, file);
  const kinds = (await readLedger(file)).map((x) => x.kind);
  assert.deepEqual(kinds, ['run', 'window', 'limit']);
  assert.ok(!readFileSync(file, 'utf8').includes('rateLimits'), 'spend rows hold only spend');
});

// ---- routing ----

test('route skips agents that are out and tries low ones last', () => {
  const cfg = { ...DEFAULT_CONFIG } as KaizenConfig;
  const all = new Set(['claude', 'codex', 'opencode']);
  const fuel: FuelMap = new Map([['claude', { state: 'out', resetsAt: Date.now() + H }]]);
  assert.equal(route('implement', all, cfg, undefined, fuel).harness, 'codex');
  fuel.set('codex', { state: 'low' });
  assert.equal(route('implement', all, cfg, undefined, fuel).harness, 'opencode');
  assert.equal(route('implement', all, { ...cfg, fuel: { prefer: ['codex'] } }, undefined, new Map([['claude', { state: 'low' }]])).harness, 'codex');
  assert.throws(() => route('implement', all, cfg, { harness: 'claude' }, fuel), /claude is out of usage until/);
  assert.throws(() => route('debug', all, cfg, undefined, new Map([['claude', { state: 'out' }], ['codex', { state: 'out' }]])), /out of usage right now/);
  assert.equal(route('implement', all, cfg).harness, 'claude', 'no fuel data: unchanged');
});

test('fuel travels with the message, never in the cached system prompt', () => {
  const p = managerPrompt('fix it', [], 'notes', false, '- codex: low (91% of 5h)');
  assert.match(p, /Agent fuel now:\n- codex: low/);
  assert.doesNotMatch(managerPrompt('fix it', [], 'notes'), /Agent fuel/);
});

// ---- failover, end to end with stand-in agents ----

function repo(config: object = {}): string {
  const r = mkdtempSync(join(tmpdir(), 'kz-fuel-'));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: r });
  git('init', '-q');
  git('config', 'user.email', 't@t');
  git('config', 'user.name', 't');
  writeFileSync(join(r, '.gitignore'), '.kaizen/\n');
  writeFileSync(join(r, 'README.md'), 'demo\n');
  git('add', '-A');
  git('commit', '-qm', 'init');
  mkdirSync(join(r, '.kaizen'));
  writeFileSync(join(r, '.kaizen', 'config.json'), JSON.stringify(config));
  return r;
}

/** A stand-in Codex: finishes WRITE <file>, keeping what an earlier agent left in it. */
function fakeCodexDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'kz-fakecodex-'));
  const bin = join(dir, 'codex');
  writeFileSync(bin, `#!/usr/bin/env node
import fs from 'node:fs';
const a = process.argv.slice(2);
const out = (o) => console.log(JSON.stringify(o));
if (a.includes('--help')) { console.log('--json --sandbox'); process.exit(0); }
if (a.includes('--version')) { console.log('0.0.1'); process.exit(0); }
const task = a.at(-1);
const file = task.match(/WRITE (\\S+)/)?.[1];
const before = file && fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
if (file) fs.writeFileSync(file, before + 'finished by codex' + (/usage limit/.test(task) ? ' (told about the limit)' : '') + '\\n');
out({ type: 'item.completed', item: { type: 'agent_message', text: 'Finished ' + file } });
out({ type: 'turn.completed', usage: { input_tokens: 30, output_tokens: 5 } });
`);
  chmodSync(bin, 0o755);
  return dir;
}

async function withAgents<T>(dirs: string[], fn: () => Promise<T>): Promise<T> {
  const old = { PATH: process.env.PATH, HOME: process.env.KAIZEN_HOME };
  process.env.PATH = [...dirs, FAKE_BIN, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter);
  process.env.KAIZEN_HOME = mkdtempSync(join(tmpdir(), 'kz-fuelhome-'));
  try {
    return await fn();
  } finally {
    process.env.PATH = old.PATH;
    if (old.HOME === undefined) delete process.env.KAIZEN_HOME;
    else process.env.KAIZEN_HOME = old.HOME;
  }
}

const noBrain = { id: 'none', label: 'none', ask: async () => { throw new Error('the manager should not be asked during a failover'); } };

test('a part whose agent hits its usage limit finishes on another agent from the same work, without a retry', async () => {
  const r = repo();
  await withAgents([fakeCodexDir()], async () => {
    const events: OrchestraEvent[] = [];
    const config: KaizenConfig = { ...DEFAULT_CONFIG, profiles: { implement: { harness: 'claude', model: 'opus' } }, verify: 'test -f a.txt', manager: { retries: 0 } };
    const plan = await orchestrate({
      repo: r, request: 'write a', text: 'One part.', memory: '', config, available: new Set(['claude', 'codex']), brain: noBrain,
      subtasks: [{ id: 'a', title: 'Write a', kind: 'implement', harness: 'claude', prompt: 'LIMIT WRITE a.txt' }],
      onEvent: (e) => events.push(e),
    });
    const a = plan.subtasks[0]!;
    assert.equal(a.status, 'passed', a.note);
    assert.equal(a.profile?.harness, 'codex');
    assert.deepEqual(a.attempts?.map((x) => [x.harness, x.limit ?? false]), [['claude', true], ['codex', false]]);
    const content = execFileSync('git', ['show', `${a.branch}:a.txt`], { cwd: r, encoding: 'utf8' });
    assert.equal(content, 'half by claude\nfinished by codex (told about the limit)\n', 'codex continued from claude\'s work and was told why');
    assert.ok(events.some((e) => e.type === 'recover' && e.action === 'failover' && /codex is continuing/.test(e.note)));
    const ledger = await readLedger(join(process.env.KAIZEN_HOME!, 'ledger.jsonl'));
    assert.ok(ledger.some((x) => x.harness === 'claude' && x.kind === 'limit'));
    assert.equal(gauge('claude', ledger).state, 'out');
    // The stopped run was cleaned up once the next agent had its work.
    const worktrees = execFileSync('git', ['worktree', 'list'], { cwd: r, encoding: 'utf8' }).trim().split('\n');
    assert.equal(worktrees.length, 2, worktrees.join('\n'));
  });
});

test('billing failure hands off partial work and skips Claude for later parts', async () => {
  const r = repo();
  await withAgents([fakeCodexDir()], async () => {
    const plan = await orchestrate({
      repo: r, request: 'write files', text: 'Two parts.', memory: '', brain: noBrain,
      config: { ...DEFAULT_CONFIG, manager: { retries: 0, reviewCode: false } },
      available: new Set(['claude', 'codex']),
      subtasks: [
        { id: 'a', title: 'Write a', kind: 'implement', harness: 'claude', prompt: 'ACCOUNT_UNAVAILABLE WRITE a.txt' },
        { id: 'b', title: 'Write b', kind: 'implement', harness: 'claude', prompt: 'WRITE b.txt', dependsOn: ['a'] },
      ],
    });
    const [a, b] = plan.subtasks;
    assert.equal(a?.status, 'passed', a?.note);
    assert.equal(b?.status, 'passed', b?.note);
    assert.deepEqual(a?.attempts?.map((x) => x.harness), ['claude', 'codex']);
    assert.deepEqual(b?.attempts?.map((x) => x.harness), ['codex']);
    assert.equal(execFileSync('git', ['show', `${a?.branch}:a.txt`], { cwd: r, encoding: 'utf8' }),
      'half by claude\nfinished by codex\n');
    assert.equal(plan.waiting, undefined);
  });
});

test('billing failure without a fallback directs to Settings without waiting', async () => {
  const r = repo();
  await withAgents([], async () => {
    const plan = await orchestrate({
      repo: r, request: 'write a', text: 'One part.', memory: '', brain: noBrain,
      config: { ...DEFAULT_CONFIG }, available: new Set(['claude']),
      subtasks: [{ id: 'a', title: 'Write a', kind: 'implement', prompt: 'ACCOUNT_UNAVAILABLE WRITE a.txt' }],
    });
    assert.match(plan.subtasks[0]?.note ?? '', /Open Settings to connect an agent/);
    assert.equal(plan.subtasks[0]?.attempts?.length, 1);
    assert.equal(plan.waiting, undefined);
    assert.equal(plan.waitUntil, undefined);
  });
});

test('rejected worker switch preserves partial edits without launching the replacement', async () => {
  const r = repo();
  await withAgents([fakeCodexDir()], async () => {
    const offers: string[] = [];
    const plan = await orchestrate({
      repo: r, request: 'write a', text: 'One part.', memory: '', brain: noBrain,
      config: { ...DEFAULT_CONFIG, manager: { retries: 0 } }, available: new Set(['claude', 'codex']),
      subtasks: [{ id: 'a', title: 'Write a', kind: 'implement', harness: 'claude', prompt: 'ACCOUNT_UNAVAILABLE WRITE a.txt' }],
      approveProviderSwitch: async ({ from, to }) => { offers.push(`${from.id}→${to.id}`); return false; },
    });
    const part = plan.subtasks[0]!;
    assert.deepEqual(offers, ['claude→codex']);
    assert.deepEqual(part.attempts?.map((attempt) => attempt.harness), ['claude']);
    assert.match(part.note ?? '', /Provider switch declined/);
    assert.equal(execFileSync('git', ['show', `${part.branch}:a.txt`], { cwd: r, encoding: 'utf8' }), 'half by claude\n');
  });
});

test('code review switches after an unavailable reviewer without publishing its error', async () => {
  const r = repo();
  await withAgents([fakeCodexDir()], async () => {
    const events: OrchestraEvent[] = [];
    let checked = 0;
    const judge = { id: 'claude', label: 'Claude', ask: async () => { throw new Error('PRIVATE_PROVIDER_ERROR'); } };
    const brain = { id: 'codex', label: 'Codex', ask: async () => {
      checked++;
      return JSON.stringify({ passed: true, reason: 'File created.', checks: [{ met: true }, { met: true }, { met: true }] });
    } };
    const plan = await orchestrate({
      repo: r, request: 'write a', text: 'One part.', memory: '', brain, judge,
      config: { ...DEFAULT_CONFIG, verify: 'test -f a.txt', manager: { retries: 0 } },
      available: new Set(['codex']),
      subtasks: [{ id: 'a', title: 'Write a', kind: 'implement', prompt: 'WRITE a.txt', done: ['a.txt exists'] }],
      onEvent: (event) => events.push(event),
    });
    assert.equal(checked, 1);
    assert.equal(plan.subtasks[0]?.status, 'passed');
    assert.equal(plan.subtasks[0]?.check?.by, 'Codex');
    assert.doesNotMatch(JSON.stringify(events), /PRIVATE_PROVIDER_ERROR/);
  });
});

test('when every agent is out, the part stops with when they come back, and nothing retries', async () => {
  const r = repo();
  await withAgents([], async () => {
    const config: KaizenConfig = { ...DEFAULT_CONFIG, verify: 'test -f a.txt' };
    const plan = await orchestrate({
      repo: r, request: 'write a', text: 'One part.', memory: '', config, available: new Set(['claude']), brain: noBrain,
      subtasks: [{ id: 'a', title: 'Write a', kind: 'implement', prompt: 'LIMIT WRITE a.txt' }],
    });
    const a = plan.subtasks[0]!;
    assert.equal(a.status, 'error');
    assert.match(a.note ?? '', /every agent that can do this is out of usage until/);
    assert.equal(a.attempts?.length, 1);
  });
});

test('failover off: a limit hit goes to the normal recovery path', async () => {
  const r = repo();
  await withAgents([fakeCodexDir()], async () => {
    const config: KaizenConfig = { ...DEFAULT_CONFIG, verify: 'test -f a.txt', fuel: { failover: false }, manager: { retries: 0 } };
    const plan = await orchestrate({
      repo: r, request: 'write a', text: 'One part.', memory: '', config, available: new Set(['claude', 'codex']), brain: noBrain,
      subtasks: [{ id: 'a', title: 'Write a', kind: 'implement', harness: 'claude', prompt: 'LIMIT WRITE a.txt' }],
    });
    assert.equal(plan.subtasks[0]!.status, 'error');
    assert.equal(plan.subtasks[0]!.attempts?.length, 1);
  });
});

test('a clean exit whose handoff says it stopped at the limit, or lists work left, is not a finished part', () => {
  assert.ok(handoffLimit('Your usage limit was reached, so I stopped partway. The foundation is **not finished**.'));
  assert.equal(handoffLimit('Added handling for the usage limit reached error in api.ts.'), undefined, 'a summary about rate-limit code is not a stop');
  assert.ok(unfinished('Built the schema.\n\n**Left to do:**\n- tests\n- docs'));
  assert.ok(unfinished('## Remaining\n- the mock'));
  assert.equal(unfinished('Done. Everything left to do in the issue is now handled.'), false);
});

test('a part that exits with work left is retried from its own branch, even when Kai cannot re-plan', async () => {
  const r = repo();
  await withAgents([], async () => {
    const events: OrchestraEvent[] = [];
    const config: KaizenConfig = { ...DEFAULT_CONFIG, verify: 'test -f half.txt', manager: { retries: 2 } };
    const plan = await orchestrate({
      repo: r, request: 'build it', text: 'One part.', memory: '', config, available: new Set(['claude']), brain: noBrain,
      subtasks: [{ id: 'a', title: 'Build it', kind: 'implement', harness: 'claude', prompt: 'UNFINISHED build it' }],
      onEvent: (e) => events.push(e),
    });
    const a = plan.subtasks[0]!;
    assert.equal(a.status, 'passed', a.note);
    assert.equal(a.attempts?.length, 2);
    assert.ok(events.some((e) => e.type === 'recover' && e.action === 'retry' && /could not re-plan/.test(e.note)), 'the fallback retry is reported');
    const files = execFileSync('git', ['ls-tree', '--name-only', a.branch!], { cwd: r, encoding: 'utf8' });
    assert.match(files, /half\.txt/, 'the first attempt\'s work was kept');
    assert.match(files, /whole\.txt/);
  });
});

test('the plan report leads with where it broke, not the old proposal', () => {
  const plan = {
    id: 'p', request: 'r', text: 'Here is the plan', createdAt: '', status: 'done',
    subtasks: [
      { id: 'a', title: 'Foundation', kind: 'implement', prompt: 'x', status: 'failed', note: 'npm run verify failed', attempts: [{ status: 'failed' }, { status: 'failed' }, { status: 'failed' }] },
      { id: 'b', title: 'Members', kind: 'implement', prompt: 'y', status: 'skipped', dependsOn: ['a'] },
    ],
  } as any;
  const h = planHeadline(plan);
  assert.match(h, /^The plan failed at "Foundation" after 3 tries: npm run verify failed/);
  assert.match(h, /1 part that needed it did not run/);
  assert.doesNotMatch(h, /Here is the plan/);
});

test('a plan that did not fully pass resumes: passed parts stay, the rest run again with a fresh retry budget', async () => {
  const r = repo();
  await withAgents([], async () => {
    const config: KaizenConfig = { ...DEFAULT_CONFIG, verify: 'true', manager: { retries: 0 } };
    const base = { repo: r, request: 'two parts', text: 'Two parts.', memory: '', config, available: new Set(['claude'] as const), brain: noBrain };
    const first = await orchestrate({
      ...base,
      subtasks: [
        { id: 'a', title: 'Write a', kind: 'implement', harness: 'claude', prompt: 'WRITE a.txt', files: ['a.txt'] },
        { id: 'b', title: 'Write b', kind: 'implement', harness: 'claude', prompt: 'NEED ready.txt WRITE b.txt', files: ['b.txt'] },
      ],
    });
    assert.deepEqual(first.subtasks.map((s) => s.status), ['passed', 'error']);
    assert.ok(resumable(first));
    // The person fixes what was missing, then says "resume".
    writeFileSync(join(r, 'ready.txt'), 'ok\n');
    execFileSync('git', ['add', '.'], { cwd: r });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'ready'], { cwd: r });
    const again = await orchestrate({ ...base, subtasks: first.subtasks, resume: first });
    assert.equal(again.id, first.id, 'the same plan carries on');
    assert.deepEqual(again.subtasks.map((s) => s.status), ['passed', 'passed']);
    assert.equal(again.subtasks[0]!.runId, first.subtasks[0]!.runId, 'the passed part did not run again');
    assert.equal(again.subtasks[1]!.earlier?.length, 1, 'the failed try is kept as history');
    assert.equal(again.resumedAt?.length, 1);
    assert.ok(!resumable(again));
  });
});

test('when Kai gives up, the failed part keeps its branch: the report names it, resume builds on it, drop deletes it', async () => {
  const r = repo();
  const git = (...a: string[]) => execFileSync('git', a, { cwd: r, encoding: 'utf8' }).trim();
  const branches = () => git('branch', '--list', 'kaizen/*', '--format=%(refname:short)').split('\n').filter(Boolean);
  const gaveUp = { id: 'kai', label: 'kai', ask: async () => JSON.stringify({ action: 'give_up', note: 'This needs you: a site is blocked.' }) };
  await withAgents([], async () => {
    const base = { repo: r, request: 'one part', text: 'One part.', memory: '', available: new Set(['claude'] as const), brain: gaveUp };
    const subtasks = [{ id: 'a', title: 'Write a', kind: 'implement' as const, harness: 'claude' as const, prompt: 'WRITE a.txt', files: ['a.txt'] }];
    const failing: KaizenConfig = { ...DEFAULT_CONFIG, verify: 'false', manager: { retries: 1, reviewCode: false } };
    const first = await orchestrate({ ...base, config: failing, subtasks });
    const a = first.subtasks[0]!;
    assert.equal(a.status, 'failed');
    assert.ok(a.branch, 'the part still names its branch');
    const work = git('rev-parse', a.branch);
    assert.match(git('show', '--stat', work), /a\.txt/, 'the work is on it');
    assert.ok(!existsSync(join(r, '.kaizen', 'worktrees', a.runId!)), 'its worktree is freed');
    assert.ok(planReport(first).includes(a.branch), 'the report says where the work is');

    const again = await orchestrate({ ...base, config: { ...failing, verify: 'true' }, subtasks: first.subtasks, resume: first });
    assert.equal(again.subtasks[0]!.status, 'passed');
    git('merge-base', '--is-ancestor', work, again.subtasks[0]!.branch!); // throws when the work was not built on
    assert.deepEqual(branches(), [again.subtasks[0]!.branch], 'the old copy is gone once the new run has it');

    const other = await orchestrate({ ...base, config: failing, subtasks });
    assert.equal(branches().length, 2, JSON.stringify(other.subtasks[0]));
    await decidePlan(r, other.id, false);
    assert.deepEqual(branches(), [again.subtasks[0]!.branch], 'an explicit drop still deletes it');
  });
});

test('when an agent crashes after writing files and Kai gives up, the part keeps its branch', async () => {
  const r = repo();
  const gaveUp = { id: 'kai', label: 'kai', ask: async () => JSON.stringify({ action: 'give_up', note: 'This needs you.' }) };
  await withAgents([], async () => {
    const plan = await orchestrate({
      repo: r, request: 'one part', text: 'One part.', memory: '', available: new Set(['claude'] as const), brain: gaveUp,
      config: { ...DEFAULT_CONFIG, manager: { retries: 1, reviewCode: false } },
      subtasks: [{ id: 'a', title: 'Write a', kind: 'implement', harness: 'claude', prompt: 'CRASH WRITE a.txt' }],
    });
    const a = plan.subtasks[0]!;
    assert.equal(a.status, 'error');
    assert.ok(a.branch, 'the part still names its branch');
    assert.equal(a.diff?.files, 1);
    assert.match(execFileSync('git', ['show', '--stat', a.branch], { cwd: r, encoding: 'utf8' }), /a\.txt/, 'the work is on it');
    assert.ok(planReport(plan).includes(a.branch), 'the report says where the work is');
  });
});

test('a retry is graded on everything the part changed, not only on what the last attempt added', async () => {
  const r = repo();
  const graded: string[] = [];
  const prompts = ['WRITE b.txt', 'Look again and change nothing.'];
  const brain = { id: 'kai', label: 'kai', ask: async (p: string) => {
    if (!p.includes('\nDiff:\n')) return JSON.stringify({ action: 'retry', prompt: prompts.shift(), note: 'Again.' });
    graded.push(p);
    const met = graded.length === 3;
    return JSON.stringify({ checks: [1, 2, 3].map((n) => ({ check: `check ${n}`, met })), passed: met, reason: 'ok' });
  } };
  await withAgents([], async () => {
    const plan = await orchestrate({
      repo: r, request: 'one part', text: 'One part.', memory: '', available: new Set(['claude'] as const), brain,
      config: { ...DEFAULT_CONFIG, verify: 'true', manager: { retries: 2 } },
      subtasks: [{ id: 'a', title: 'Write a', kind: 'implement', harness: 'claude', prompt: 'WRITE a.txt' }],
    });
    assert.equal(graded.length, 3, 'a retry that changes nothing is still graded');
    assert.match(graded[0]!, /\+\+\+ b\/a\.txt/);
    assert.doesNotMatch(graded[0]!, /several attempts/);
    for (const p of graded.slice(1)) assert.match(p, /several attempts[\s\S]*\+\+\+ b\/a\.txt[\s\S]*\+\+\+ b\/b\.txt/, 'the first attempt is still in the diff');
    assert.equal(plan.subtasks[0]!.status, 'passed', JSON.stringify(plan.subtasks[0]!.check));
  });
});

test('serious review findings are read from headings, labels and tags, not from praise', () => {
  assert.deepEqual(seriousFindings('### High\n- totals cut at 1,000 rows\n- double booking\n\n### Medium\n- naming'), ['totals cut at 1,000 rows', 'double booking']);
  assert.deepEqual(seriousFindings('1. **High**: secrets reach the browser\n2. Low: a typo'), ['**High**: secrets reach the browser']);
  assert.deepEqual(seriousFindings('- [P0] data loss on retry\n- (critical) auth bypass\n- Severity: high. SQL injection'), ['[P0] data loss on retry', '(critical) auth bypass', 'Severity: high. SQL injection']);
  assert.deepEqual(seriousFindings('High-level, this looks good.\n- Test coverage is high.\n### High\n- None\nNo high or critical issues.'), []);
  assert.deepEqual(seriousFindings(undefined), []);
});

test('a review that passes with high-severity findings gets a part that fixes them, from the reviewed work', async () => {
  const r = repo();
  await withAgents([], async () => {
    const events: OrchestraEvent[] = [];
    const config: KaizenConfig = { ...DEFAULT_CONFIG, verify: 'true', manager: { retries: 0 } };
    const plan = await orchestrate({
      repo: r, request: 'build and review', text: 'Two parts.', memory: '', config, available: new Set(['claude']), brain: noBrain,
      subtasks: [
        { id: 'a', title: 'Build finances', kind: 'implement', harness: 'claude', prompt: 'WRITE fin.txt' },
        { id: 'b', title: 'Review finances', kind: 'review', harness: 'claude', prompt: 'REVIEWHIGH the finances module', dependsOn: ['a'] },
      ],
      onEvent: (e) => events.push(e),
    });
    const fix = plan.subtasks.find((s) => s.fixes === 'b');
    assert.ok(fix, 'a fix part was added');
    assert.deepEqual(fix.dependsOn, ['a']);
    assert.equal(fix.status, 'passed', fix.note);
    assert.match(fix.prompt, /1,000-row API cap/);
    assert.doesNotMatch(fix.prompt, /Naming/, 'medium findings are not forced');
    const files = execFileSync('git', ['ls-tree', '--name-only', fix.branch!], { cwd: r, encoding: 'utf8' });
    assert.match(files, /fin\.txt/, 'the fix starts from the reviewed work');
    assert.match(files, /fixed\.txt/);
    assert.ok(events.some((e) => e.type === 'recover' && /2 high-severity issues/.test(e.note)));
    assert.equal(plan.subtasks.filter((s) => s.fixes).length, 1, 'one round only');
  });
  await withAgents([], async () => {
    const config: KaizenConfig = { ...DEFAULT_CONFIG, verify: 'true', manager: { retries: 0, fixReviews: false } };
    const plan = await orchestrate({
      repo: repo(), request: 'review', text: 'One part.', memory: '', config, available: new Set(['claude']), brain: noBrain,
      subtasks: [{ id: 'b', title: 'Review', kind: 'review', harness: 'claude', prompt: 'REVIEWHIGH it' }],
    });
    assert.equal(plan.subtasks.length, 1, 'fixReviews: false leaves the review as it is');
  });
});

// ---- token budget and the default handoff, end to end ----

test('token budget: warns at 80%, then no new part starts at 100% and the plan says why', async () => {
  const r = repo();
  await withAgents([], async () => {
    const events: OrchestraEvent[] = [];
    // Each stand-in part uses 70 tokens: the first one alone passes 80% of 85 and the second reaches 100%.
    const config: KaizenConfig = { ...DEFAULT_CONFIG, verify: 'true', manager: { retries: 0, parallel: 1, reviewCode: false, tokenBudget: 85 } };
    const plan = await orchestrate({
      repo: r, request: 'write three files', text: 'Three parts.', memory: '', config, available: new Set(['claude']), brain: noBrain,
      subtasks: [
        { id: 'a', title: 'Write a', kind: 'implement', harness: 'claude', prompt: 'WRITE a.txt' },
        { id: 'b', title: 'Write b', kind: 'implement', harness: 'claude', prompt: 'WRITE b.txt', dependsOn: ['a'] },
        { id: 'c', title: 'Write c', kind: 'implement', harness: 'claude', prompt: 'WRITE c.txt', dependsOn: ['b'] },
      ],
      onEvent: (e) => events.push(e),
    });
    const levels = events.filter((e): e is Extract<OrchestraEvent, { type: 'tokens' }> => e.type === 'tokens').map((e) => e.level);
    assert.deepEqual(levels, ['warn', 'out']);
    assert.deepEqual(plan.subtasks.map((s) => s.status), ['passed', 'passed', 'skipped']);
    assert.equal(plan.subtasks[2]!.note, 'token budget used up');
    assert.equal(plan.limitTokens, 85);
    assert.match(plan.stopped ?? '', /token budget of 85 is used up \(140 used\): no new part starts/);
  });
});

test('the default handoff: written when a plan ends, shown to the next plan\'s parts; "handoff": false turns it off', async () => {
  const r = repo();
  await withAgents([], async () => {
    const config: KaizenConfig = { ...DEFAULT_CONFIG, verify: 'test -f a.txt', manager: { retries: 0, reviewCode: false } };
    const first = await orchestrate({
      repo: r, request: 'write a', text: 'One part.', memory: '', config, available: new Set(['claude']), brain: noBrain,
      subtasks: [{ id: 'a', title: 'Write a', kind: 'implement', harness: 'claude', prompt: 'WRITE a.txt' }],
    });
    const latest = readFileSync(join(r, '.kaizen', 'handoffs', 'latest.md'), 'utf8');
    assert.match(latest, new RegExp(`# Handoff · ${first.id}`));
    assert.match(latest, /\*\*Asked\*\* — write a/);
    assert.match(latest, /files: a\.txt/);
    assert.match(latest, /`test -f a\.txt`: passed in 1 of 1/);
    const prompts: string[] = [];
    await orchestrate({
      repo: r, request: 'write b', text: 'One part.', memory: '', config: { ...config, verify: 'test -f b.txt' }, available: new Set(['claude']), brain: noBrain,
      subtasks: [{ id: 'b', title: 'Write b', kind: 'implement', harness: 'claude', prompt: 'WRITE b.txt' }],
      onEvent: (e) => { if (e.type === 'subtask' && e.runId) prompts.push(readFileSync(join(r, '.kaizen', 'runs', e.runId, 'run.json'), 'utf8')); },
    });
    assert.ok(prompts.some((p) => p.includes(`Last handoff in this repo`) && p.includes(first.id)), 'the second plan\'s part was told about the first');

    const off = repo();
    await orchestrate({
      repo: off, request: 'write a', text: 'One part.', memory: '', config: { ...config, handoff: false }, available: new Set(['claude']), brain: noBrain,
      subtasks: [{ id: 'a', title: 'Write a', kind: 'implement', harness: 'claude', prompt: 'WRITE a.txt' }],
    });
    assert.equal(existsSync(join(off, '.kaizen', 'handoffs')), false);
  });
});

test('replanning with a new part carries forward work from the failed attempt', async () => {
  const r = repo();
  const brain = { id: 'kai', label: 'kai', ask: async () => JSON.stringify({
    action: 'add',
    note: 'Generate the missing prerequisite.',
    subtasks: [{ id: 'ready', title: 'Prepare prerequisite', kind: 'implement', prompt: 'WRITE ready.txt' }],
  }) };
  await withAgents([], async () => {
    const plan = await orchestrate({
      repo: r, request: 'write the feature', text: 'Write it.', memory: '',
      available: new Set(['claude'] as const), brain,
      config: {
        ...DEFAULT_CONFIG,
        verify: 'test ! -f a.txt || test -f ready.txt',
        manager: { retries: 1, reviewCode: false },
      },
      subtasks: [{ id: 'a', title: 'Write feature', kind: 'implement', harness: 'claude', prompt: 'WRITE a.txt' }],
    });
    const part = plan.subtasks.find((s) => s.id === 'a')!;
    assert.equal(part.status, 'passed', part.note);
    assert.equal(part.attempts?.length, 2);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: r, encoding: 'utf8' }).trim();
    const history = git('log', '--format=%h', part.branch!, '--', 'a.txt');
    assert.equal(history.split('\n').length, 1, 'the retry inherits the first write without rewriting it');
    assert.equal(history, git('log', '--format=%h', '--diff-filter=A', part.branch!, '--', 'a.txt'));
    assert.match(git('ls-tree', '--name-only', part.branch!), /ready\.txt/);
    assert.equal(git('rev-list', '--count', 'HEAD..' + part.branch!), '3', 'both branches and the merge are present');
  });
});
