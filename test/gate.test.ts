import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { buildClaudeArgs } from '../src/adapters/claude.js';
import { buildCodexArgs } from '../src/adapters/codex.js';
import { openCodeEnv } from '../src/adapters/opencode.js';
import { kaizenBrief } from '../src/adapters/types.js';
import { parseReview, workspaceDigest } from '../src/core/check.js';
import { DEFAULT_CONFIG, type KaizenConfig } from '../src/core/config.js';
import { classifyTool, gateSpec, loadConnectors, toolWords, type Connectors } from '../src/core/connectors.js';
import { dropDraft, getDraft, listDrafts, sendDraft, summarizeCall } from '../src/core/drafts.js';
import { managerSystem, parseDecision } from '../src/core/manager.js';
import { McpClient } from '../src/core/mcpclient.js';
import { decidePlan, orchestrate, planReport } from '../src/core/orchestrate.js';
import { ACT_NOTE } from '../src/daemon/gate.js';

const FAKE_BIN = resolve(process.cwd(), 'test', 'fixtures', 'bin');
const FAKE_MCP = resolve(process.cwd(), 'test', 'fixtures', 'fake-mcp.mjs');

// ---- read or act ----

test('classifyTool: names, hints and lists; anything unclear is an action', () => {
  const t = (name: string, annotations?: object) => classifyTool({ name, annotations });
  assert.equal(t('send_email'), 'act');
  assert.equal(t('list_messages'), 'read');
  assert.equal(t('searchThreads'), 'read');
  assert.equal(t('get_or_create_label'), 'act');
  assert.equal(t('get_address'), 'read', '"address" is not "add"');
  assert.equal(t('send_reply', { readOnlyHint: true }), 'act', 'a read-only hint does not beat a name that acts');
  assert.equal(t('fetch_page', { destructiveHint: true }), 'act');
  assert.equal(t('list_things', { readOnlyHint: false }), 'act');
  assert.equal(t('summarize', { readOnlyHint: true }), 'read');
  assert.equal(t('frobnicate'), 'act');
  assert.equal(t('lookup_contact'), 'read');
  assert.equal(classifyTool({ name: 'frobnicate' }, { read: ['frobnicate'] }), 'read');
  assert.equal(classifyTool({ name: 'list_messages' }, { act: ['list_messages'] }), 'act');
  assert.deepEqual(toolWords('getOrCreate_label'), ['get', 'or', 'create', 'label']);
});

test('summarizeCall shows who and what first', () => {
  assert.equal(summarizeCall('mail', 'send_email', { body: 'hi', to: 'ana@x.com', subject: 'Friday' }), 'mail · send_email — to: ana@x.com · subject: Friday · body: hi');
  assert.equal(summarizeCall('fs', 'touch', {}), 'fs · touch');
});

// ---- the gate over stdio, with a fake mail connector ----

function setup() {
  const home = mkdtempSync(join(tmpdir(), 'kz-gate-'));
  const sent = join(home, 'sent.jsonl');
  const connectors: Connectors = { mail: { command: process.execPath, args: [FAKE_MCP], env: { FAKE_MCP_SENT: sent }, description: 'read and draft email' } };
  return { home, sent, connectors, draftsDir: join(home, 'drafts') };
}

test('the gate passes reads through, turns acts into drafts, and nothing is sent until approved', async () => {
  const { sent, connectors, draftsDir } = setup();
  const spec = gateSpec('mail', connectors.mail!, { draftsDir, planId: 'plan-1', subtaskId: 'a', title: 'Reply to Ana' });
  const gate = new McpClient({ command: spec.command, args: spec.args, env: spec.env });
  try {
    const init = await gate.initialize();
    assert.equal(init.serverInfo.name, 'kaizen-gate:mail');
    const tools = await gate.listTools();
    const byName = new Map(tools.map((t) => [t.name, t]));
    assert.ok(!byName.get('search_mail')!.description!.includes(ACT_NOTE));
    assert.ok(byName.get('send_email')!.description!.startsWith(ACT_NOTE));
    assert.ok(byName.get('delete_thread')!.description!.startsWith(ACT_NOTE));

    const read = await gate.callTool('search_mail', { query: 'friday' });
    assert.match(read.content[0].text, /Ana asks if Friday works/);

    const act = await gate.callTool('send_email', { to: 'ana@example.com', subject: 'Re: Friday', body: 'Friday works.' });
    const id = act.content[0].text.match(/draft (d-[a-z0-9]+)/)?.[1];
    assert.ok(id, act.content[0].text);
    assert.match(act.content[0].text, /has not been sent/);
    assert.equal(existsSync(sent), false, 'the connector never saw the send');

    const unknown = await gate.callTool('nope', {});
    assert.equal(unknown.isError, true);
  } finally {
    gate.close();
  }

  const [d] = await listDrafts({ dir: draftsDir });
  assert.equal(d!.status, 'pending');
  assert.equal(d!.planId, 'plan-1');
  assert.equal(d!.title, 'Reply to Ana');
  assert.equal(d!.summary, 'mail · send_email — to: ana@example.com · subject: Re: Friday · body: Friday works.');

  const done = await sendDraft(d!.id, { dir: draftsDir, connectors });
  assert.equal(done.status, 'sent', done.result);
  assert.equal(done.result, 'sent to ana@example.com');
  assert.deepEqual(JSON.parse(readFileSync(sent, 'utf8')), { to: 'ana@example.com', subject: 'Re: Friday', body: 'Friday works.' }, 'exactly the recorded call');
  await assert.rejects(sendDraft(d!.id, { dir: draftsDir, connectors }), /already sent/, 'a draft is sent once');
  assert.equal(readFileSync(sent, 'utf8').trim().split('\n').length, 1);
});

test('dropping a draft discards it; a missing connector fails cleanly; bad ids are rejected', async () => {
  const { sent, connectors, draftsDir } = setup();
  const spec = gateSpec('mail', connectors.mail!, { draftsDir, tools: ['send_email'] });
  const gate = new McpClient({ command: spec.command, args: spec.args, env: spec.env });
  try {
    await gate.initialize();
    assert.deepEqual((await gate.listTools()).map((t) => t.name), ['send_email'], 'only the tools this job needs');
    await gate.callTool('send_email', { to: 'a@x' });
    await gate.callTool('send_email', { to: 'b@x' });
  } finally {
    gate.close();
  }
  const [b, a] = await listDrafts({ dir: draftsDir });
  assert.equal((await dropDraft(a!.id, draftsDir)).status, 'dropped');
  await assert.rejects(dropDraft(a!.id, draftsDir), /already dropped/);
  const failed = await sendDraft(b!.id, { dir: draftsDir, connectors: {} });
  assert.equal(failed.status, 'failed');
  assert.match(failed.result!, /No connector named mail/);
  assert.equal(existsSync(sent), false);
  assert.equal(await getDraft('../../etc/passwd', draftsDir), undefined);
  assert.deepEqual(await listDrafts({ dir: draftsDir, status: 'pending' }), []);
});

test('connectors load from ~/.kaizen/connectors.json and the project config; bad names are ignored', async () => {
  const old = process.env.KAIZEN_HOME;
  const home = mkdtempSync(join(tmpdir(), 'kz-conn-'));
  process.env.KAIZEN_HOME = home;
  try {
    writeFileSync(join(home, 'connectors.json'), JSON.stringify({ mail: { command: 'x' }, 'Bad Name': { command: 'y' }, broken: { args: [] } }));
    const c = await loadConnectors({ connectors: { slack: { command: 'z' } } });
    assert.deepEqual(Object.keys(c).sort(), ['mail', 'slack']);
  } finally {
    if (old === undefined) delete process.env.KAIZEN_HOME;
    else process.env.KAIZEN_HOME = old;
  }
});

// ---- agents get the gate ----

test('every MCP-capable adapter gets the gated connectors next to ask_manager', () => {
  const ask = { name: 'kaizen', command: 'node', args: ['mcp.js'], env: { A: '1' } };
  const mail = { name: 'mail', command: 'node', args: ['gate.js'], env: { KAIZEN_GATE: '{}' } };
  const profile = { harness: 'claude' };
  const flags = new Set(['--mcp-config', '--append-system-prompt']);
  const args = buildClaudeArgs({ prompt: 'p', profile, mcp: ask, tools: [mail], job: 'task' }, flags);
  const cfg = JSON.parse(args[args.indexOf('--mcp-config') + 1]!);
  assert.deepEqual(Object.keys(cfg.mcpServers), ['kaizen', 'mail']);
  assert.ok(args.includes('mcp__mail'), 'all gated tools allowed: the gate is the safety');
  assert.match(args[args.indexOf('--append-system-prompt') + 1]!, /not a coding task[\s\S]*Connectors for this task: mail/);
  const codex = buildCodexArgs({ prompt: 'p', profile: { harness: 'codex' }, mcp: ask, tools: [mail], job: 'task' }, '--json --sandbox --skip-git-repo-check');
  assert.ok(codex.includes('--skip-git-repo-check'));
  assert.ok(codex.some((x) => x.startsWith('mcp_servers.mail.command=')));
  assert.deepEqual(Object.keys(JSON.parse(openCodeEnv(ask, [mail])!.OPENCODE_CONFIG_CONTENT!).mcp), ['kaizen', 'mail']);
  assert.doesNotMatch(kaizenBrief('npm test'), /Connectors/);
});

test('the manager learns connectors and task jobs; unknown connectors are dropped', () => {
  const connectors = { names: ['mail'], text: '- mail: read and draft email' };
  const sys = managerSystem({ available: ['claude', 'hermes'], capabilities: '', inRepo: true, connectors });
  assert.match(sys, /- mail: read and draft email/);
  assert.match(sys, /Give connector parts to claude\./);
  assert.match(sys, /"job":"code\|task\|device"/);
  const d = parseDecision(JSON.stringify({ action: 'plan', text: 't', subtasks: [
    { id: 'a', prompt: 'reply to Ana', connectors: ['mail', 'nope'] },
    { id: 'b', prompt: 'summarize', job: 'task' },
    { id: 'c', prompt: 'fix bug' },
    { id: 'd', prompt: 'read issue then fix', connectors: ['mail'], job: 'code' },
  ] }), { available: ['claude'], inRepo: true, connectors });
  assert.equal(d.action, 'plan');
  const s = d.action === 'plan' ? d.subtasks : [];
  assert.deepEqual([s[0]!.job, s[0]!.connectors], ['task', ['mail']]);
  assert.equal(s[1]!.job, 'task');
  assert.equal(s[2]!.job, undefined);
  assert.deepEqual([s[3]!.job, s[3]!.connectors], [undefined, ['mail']]);
});

test('parseReview fails anything that is not a clear pass', () => {
  assert.deepEqual(parseReview('{"passed":true,"reason":"All three replies drafted."}'), { passed: true, reason: 'All three replies drafted.' });
  assert.equal(parseReview('{"passed":"yes"}').passed, false);
  assert.equal(parseReview('looks fine to me').passed, false);
});

test('workspaceDigest shows produced files, skipping hidden ones', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kz-ws-'));
  writeFileSync(join(dir, 'notes.md'), '# Notes\nFriday works.');
  writeFileSync(join(dir, '.secret'), 'x');
  const d = await workspaceDigest(dir);
  assert.match(d, /--- notes\.md \(\d+ bytes\)\n# Notes/);
  assert.doesNotMatch(d, /secret/);
  assert.equal(await workspaceDigest(undefined), '(no files)');
});

// ---- a task job end to end ----

function repo(): string {
  const r = mkdtempSync(join(tmpdir(), 'kz-task-'));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: r });
  git('init', '-q');
  git('config', 'user.email', 't@t');
  git('config', 'user.name', 't');
  writeFileSync(join(r, '.gitignore'), '.kaizen/\n');
  writeFileSync(join(r, 'README.md'), 'demo\n');
  git('add', '-A');
  git('commit', '-qm', 'init');
  mkdirSync(join(r, '.kaizen'));
  writeFileSync(join(r, '.kaizen', 'config.json'), '{}');
  return r;
}

async function withHome<T>(fn: (home: string) => Promise<T>): Promise<T> {
  const old = { PATH: process.env.PATH, HOME: process.env.KAIZEN_HOME };
  process.env.PATH = [FAKE_BIN, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter);
  const home = mkdtempSync(join(tmpdir(), 'kz-taskhome-'));
  process.env.KAIZEN_HOME = home;
  try {
    return await fn(home);
  } finally {
    process.env.PATH = old.PATH;
    if (old.HOME === undefined) delete process.env.KAIZEN_HOME;
    else process.env.KAIZEN_HOME = old.HOME;
  }
}

const brain = { id: 'none', label: 'none', ask: async () => { throw new Error('the manager is not needed here'); } };
const judge = (passed: boolean, seen: string[] = []) => ({
  id: 'judge', label: 'stub judge',
  ask: async (prompt: string) => {
    seen.push(prompt);
    // Grade every "done" check it was given, as the real reviewer is told to.
    const checks = (prompt.split('Done checks:\n')[1] ?? '').split('\n\n')[0]!.split('\n').filter(Boolean).map((l) => ({ check: l.replace(/^\d+\.\s*/, ''), met: passed }));
    return JSON.stringify({ checks, passed, reason: passed ? 'Reply drafted to Ana; notes written.' : 'The reply has no greeting.' });
  },
});

test('a task job reads mail, drafts the reply, writes to its scratch folder and is checked by review; nothing is sent', async () => {
  const r = repo();
  await withHome(async (home) => {
    const sent = join(home, 'sent.jsonl');
    const connectors: Connectors = { mail: { command: process.execPath, args: [FAKE_MCP], env: { FAKE_MCP_SENT: sent } } };
    const seen: string[] = [];
    const config: KaizenConfig = { ...DEFAULT_CONFIG, verify: 'false', manager: { retries: 0 } };
    const plan = await orchestrate({
      repo: r, request: 'reply to Ana', text: 'One task part.', memory: '', config, available: new Set(['claude']), brain, judge: judge(true, seen), connectors,
      subtasks: [{ id: 'a', title: 'Reply to Ana', kind: 'implement', harness: 'claude', job: 'task', connectors: ['mail'], prompt: 'MAILDRAFT WRITE notes.md' }],
    });
    const a = plan.subtasks[0]!;
    assert.equal(a.status, 'passed', a.note);
    assert.equal(a.check?.passed, true);
    assert.equal(a.check?.kind, 'review');
    assert.ok(a.workspace?.startsWith(join(home, 'jobs')), a.workspace);
    assert.ok(existsSync(join(a.workspace!, 'notes.md')), 'output in the scratch folder');
    assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: r, encoding: 'utf8' }).trim(), '', 'the repo is untouched');
    assert.equal(a.branch, undefined);
    assert.match(a.summary ?? '', /Ana asks if Friday works/, 'the read went through');
    const drafts = await listDrafts({ planId: plan.id });
    assert.equal(drafts.length, 1);
    assert.equal(drafts[0]!.status, 'pending');
    assert.equal(drafts[0]!.subtaskId, 'a');
    assert.equal(existsSync(sent), false, 'nothing was sent');
    assert.match(seen[0]!, /Drafts queued \(not sent\):\n- d-[a-z0-9]+: mail · send_email — to: ana@example.com/, 'the reviewer saw the draft');
    assert.match(seen[0]!, /--- notes\.md/, 'and the produced file');
    assert.equal(plan.drafts, 1);
    const report = planReport(plan);
    assert.match(report, /1 of 1 part checked by review\./);
    assert.match(report, /1 draft wait for your approval; nothing was sent/);
    assert.doesNotMatch(report, /\/keep to merge/);
    assert.ok(readdirSync(join(home, 'drafts')).length === 1);
    // Dropping the plan drops its drafts: rejected work can never be sent later.
    await decidePlan(r, plan.id, false);
    assert.equal((await listDrafts({ planId: plan.id }))[0]!.status, 'dropped');
    assert.equal(existsSync(sent), false);
  });
});

test('a task job the review rejects fails with the reason and never counts as done', async () => {
  const r = repo();
  await withHome(async () => {
    const config: KaizenConfig = { ...DEFAULT_CONFIG, manager: { retries: 0 } };
    const plan = await orchestrate({
      repo: r, request: 'notes', text: 'One task part.', memory: '', config, available: new Set(['claude']), brain, judge: judge(false),
      subtasks: [{ id: 'a', title: 'Write notes', kind: 'implement', job: 'task', prompt: 'WRITE notes.md' }],
    });
    const a = plan.subtasks[0]!;
    assert.equal(a.status, 'failed');
    assert.match(planReport(plan), /review: The reply has no greeting\./);
  });
});
