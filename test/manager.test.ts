import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { buildClaudeArgs } from '../src/adapters/claude.js';
import { codexMcpArgs } from '../src/adapters/codex.js';
import { buildHermesArgs } from '../src/adapters/hermes.js';
import { openCodeEnv } from '../src/adapters/opencode.js';
import { jsonKeys, scanCapabilities, summarizeCapabilities, tomlMcpNames, yamlMcpNames } from '../src/core/capabilities.js';
import { pickBackends } from '../src/core/chat.js';
import { extractJson, formatQuestions, parseAgentAnswer, parseDecision } from '../src/core/manager.js';
import { mergeNotes, MEMORY_LIMIT } from '../src/core/memory.js';
import { decidePlan, subtaskPrompt } from '../src/core/orchestrate.js';
import { availableManager, awaitingManager, managerTurn, type ManagerEvent } from '../src/core/turn.js';
import { handleRpc } from '../src/daemon/mcp.js';

// These tests are about the manager itself; test/adapt.test.ts covers when Noctis skips it.
process.env.KAIZEN_ADAPT ??= 'off';

const FAKE_BIN = resolve(process.cwd(), 'test', 'fixtures', 'bin');
const C = { available: ['claude' as const, 'codex' as const], inRepo: true };

test('the manager reply is parsed safely whatever the model wrote', () => {
  const plan = parseDecision('Here you go:\n```json\n{"action":"plan","text":"Two parts","subtasks":[{"id":"x","prompt":"do x","harness":"codex","kind":"debug"},{"id":"y","prompt":"do y","harness":"gemini","kind":"weird","dependsOn":["x","y","nope"]},{"id":"z","prompt":"do z","dependsOn":["later"]},{"id":"later","prompt":"p"},{"prompt":""}]}\n```', C);
  assert.equal(plan.action, 'plan');
  if (plan.action !== 'plan') return;
  assert.deepEqual(plan.subtasks.map((s) => s.id), ['x', 'y', 'z', 'later']);
  assert.equal(plan.subtasks[0]!.harness, 'codex');
  assert.equal(plan.subtasks[1]!.harness, undefined, 'unknown harness is left to the router');
  assert.equal(plan.subtasks[1]!.kind, 'implement');
  assert.deepEqual(plan.subtasks[1]!.dependsOn, ['x'], 'only earlier ids: no self-loops, no cycles');
  assert.deepEqual(plan.subtasks[2]!.dependsOn, []);

  const ask = parseDecision('{"action":"ask","text":"Quick check","questions":[{"q":"A?","options":["1","2","3","4","5"]},{"q":"B?"},{"q":"C?"},{"q":"D?"}]}', C);
  assert.equal(ask.action, 'ask');
  if (ask.action === 'ask') {
    assert.equal(ask.questions.length, 3);
    assert.equal(ask.questions[0]!.options.length, 4);
    assert.match(formatQuestions(ask), /1\. A\?\n {3}a\) 1/);
  }
  assert.deepEqual(parseDecision('just words, no JSON', C), { action: 'reply', text: 'just words, no JSON' });
  assert.equal(parseDecision('{"action":"plan","text":"t","subtasks":[{"prompt":"x"}]}', { ...C, inRepo: false }).action, 'reply', 'no repo, no plan');
  assert.deepEqual(extractJson('noise {"a":"has } and { inside","b":{"c":1}} trailing }'), { a: 'has } and { inside', b: { c: 1 } });
  assert.deepEqual(parseAgentAnswer('{"escalate":"Which?"}'), { escalate: 'Which?' });
  assert.deepEqual(parseAgentAnswer('plain text'), { answer: 'plain text' });
});

test('project notes stay deduplicated and under the limit, oldest notes first to go', () => {
  let doc = '# app\n\n## Remembered\n';
  doc = mergeNotes(doc, ['Uses pnpm', 'uses PNPM', 'x']);
  assert.equal(doc.match(/pnpm/gi)?.length, 1);
  assert.doesNotMatch(doc, /- x\n/);
  for (let i = 0; i < 80; i++) doc = mergeNotes(doc, [`fact number ${i} about the project and its conventions`]);
  assert.ok(doc.length <= MEMORY_LIMIT);
  assert.match(doc, /^# app/);
  assert.match(doc, /fact number 79/);
  assert.doesNotMatch(doc, /fact number 0 /);
});

test('capabilities: skills, plugins and MCP server names per harness, never config values', async () => {
  const home = mkdtempSync(join(tmpdir(), 'kz-home-'));
  const skill = (dir: string) => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'SKILL.md'), '---\nname: x\n---\n'); };
  skill(join(home, '.claude', 'skills', 'tdd'));
  skill(join(home, '.hermes', 'skills', 'research', 'arxiv'));
  skill(join(home, '.codex', 'skills', 'review'));
  mkdirSync(join(home, '.claude', 'plugins'), { recursive: true });
  writeFileSync(join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'caveman@market': [] } }));
  writeFileSync(join(home, '.claude.json'), JSON.stringify({ mcpServers: { github: { env: { TOKEN: 'secret-value' } } } }));
  mkdirSync(join(home, '.hermes'), { recursive: true });
  writeFileSync(join(home, '.hermes', 'config.yaml'), 'model: x\nmcp_servers:\n  browser:\n    command: y\n  files:\n    url: z\nother: 1\n');
  writeFileSync(join(home, '.codex', 'config.toml'), '[mcp_servers.node_repl]\ncommand="n"\n[mcp_servers.node_repl.env]\nK="v"\n');
  const caps = await scanCapabilities(['claude', 'hermes', 'codex'], undefined, home);
  const by = Object.fromEntries(caps.map((c) => [c.id, c]));
  assert.deepEqual(by.claude!.skills, ['tdd']);
  assert.deepEqual(by.claude!.plugins, ['caveman']);
  assert.deepEqual(by.claude!.mcp, ['github']);
  assert.deepEqual(by.hermes!.skills, ['arxiv']);
  assert.deepEqual(by.hermes!.mcp, ['browser', 'files']);
  assert.deepEqual(by.codex!.mcp, ['node_repl']);
  const text = summarizeCapabilities(caps);
  assert.match(text, /- hermes: research.*skills: arxiv/);
  assert.doesNotMatch(text, /secret-value/);
  assert.deepEqual(tomlMcpNames(''), []);
  assert.deepEqual(yamlMcpNames('a: 1\n'), []);
  assert.deepEqual(jsonKeys('// c\n{"mcp":{"k":{}}}', 'mcp'), ['k']);
});

test('ask_manager speaks MCP: initialize, list, call, and errors', async () => {
  const ask = async (q: string) => `answer to ${q}`;
  const init = (await handleRpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }, ask)) as any;
  assert.equal(init.result.protocolVersion, '2025-03-26');
  assert.equal(await handleRpc({ jsonrpc: '2.0', method: 'notifications/initialized' }, ask), undefined);
  const list = (await handleRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, ask)) as any;
  assert.equal(list.result.tools[0].name, 'ask_manager');
  const call = (await handleRpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'ask_manager', arguments: { question: 'tabs?' } } }, ask)) as any;
  assert.equal(call.result.content[0].text, 'answer to tabs?');
  const failing = (await handleRpc({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'ask_manager', arguments: { question: 'q' } } }, async () => { throw new Error('down'); })) as any;
  assert.equal(failing.result.isError, true);
  assert.equal(((await handleRpc({ jsonrpc: '2.0', id: 5, method: 'nope' }, ask)) as any).error.code, -32601);
});

test('every drivable harness gets ask_manager its own way', () => {
  const mcp = { name: 'kaizen', command: '/usr/bin/node', args: ['/x/mcp.js'], env: { KAIZEN_ASK_URL: 'http://127.0.0.1:1/ask', KAIZEN_ASK_TOKEN: 't' } };
  const claude = buildClaudeArgs({ prompt: 'p', profile: { harness: 'claude' }, mcp, skills: ['tdd'] }, new Set(['--mcp-config', '--append-system-prompt']));
  assert.deepEqual(JSON.parse(claude[claude.indexOf('--mcp-config') + 1]!).mcpServers.kaizen.args, ['/x/mcp.js']);
  assert.ok(claude.includes('mcp__kaizen__ask_manager'));
  assert.match(claude[claude.indexOf('--append-system-prompt') + 1]!, /ask_manager[\s\S]*skills where they fit: tdd/);
  const codex = codexMcpArgs(mcp);
  assert.ok(codex.includes('mcp_servers.kaizen.command="/usr/bin/node"'));
  assert.ok(codex.includes('mcp_servers.kaizen.default_tools_approval_mode="approve"'), 'headless Codex can call ask_manager');
  assert.ok(codex.includes('mcp_servers.kaizen.env={KAIZEN_ASK_URL="http://127.0.0.1:1/ask", KAIZEN_ASK_TOKEN="t"}'));
  assert.deepEqual(JSON.parse(openCodeEnv(mcp)!.OPENCODE_CONFIG_CONTENT!).mcp.kaizen.command, ['/usr/bin/node', '/x/mcp.js']);
  assert.equal(openCodeEnv(undefined), undefined);
  const hermes = buildHermesArgs({ prompt: 'p', profile: { harness: 'hermes', readOnly: true }, skills: ['arxiv'] }, '/tmp/u.json');
  assert.ok(hermes.includes('--safe-mode') && !hermes.includes('--yolo'));
  assert.equal(hermes[hermes.indexOf('--skills') + 1], 'arxiv');
  assert.equal(hermes[hermes.indexOf('--usage-file') + 1], '/tmp/u.json');
});

test('subtask prompts carry the request, sibling files and earlier handoffs, not the whole chat', () => {
  const plan = { request: 'make it fast', text: 'two parts', subtasks: [
    { id: 'a', title: 'Cache', kind: 'implement' as const, prompt: 'add cache', files: ['cache.ts'], summary: 'Added an LRU cache.' },
    { id: 'b', title: 'Use it', kind: 'implement' as const, prompt: 'use cache', dependsOn: ['a'] },
  ] };
  const p = subtaskPrompt(plan.subtasks[1]!, plan as any, 'Stack: TypeScript');
  assert.match(p, /^use cache/);
  assert.match(p, /Other agents handle: Cache \[cache\.ts\]/);
  assert.match(p, /Earlier part "Cache" is already in this checkout\. Its handoff: Added an LRU cache\./);
  assert.match(p, /Project notes: Stack: TypeScript/);
});

function passingRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), 'kz-mgr-'));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo });
  git('init', '-q');
  git('config', 'user.email', 't@t');
  git('config', 'user.name', 't');
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'demo', type: 'module', scripts: { test: 'node --test' } }));
  writeFileSync(join(repo, 'ok.test.js'), "import { test } from 'node:test';\ntest('ok', () => {});\n");
  writeFileSync(join(repo, '.gitignore'), '.kaizen/\n');
  git('add', '-A');
  git('commit', '-qm', 'init');
  mkdirSync(join(repo, '.kaizen'));
  writeFileSync(join(repo, '.kaizen', 'config.json'), JSON.stringify({ verify: 'node --test', manager: { approve: 'auto' } }));
  return repo;
}

async function withStandIn<T>(fn: () => Promise<T>): Promise<T> {
  const old = process.env.PATH;
  process.env.PATH = [FAKE_BIN, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter);
  try {
    return await fn();
  } finally {
    process.env.PATH = old;
  }
}

test('manager turn: replies, asks, then plans and runs parts in parallel with dependencies, merged only on keep', async () => {
  await withStandIn(async () => {
    const repo = passingRepo();
    const backends = await pickBackends();
    const events: ManagerEvent[] = [];
    const emit = (e: ManagerEvent) => events.push(e);

    const hi = await managerTurn({ message: 'hello', history: [], repo, backends, emit });
    assert.equal(hi.decision.action, 'reply');
    assert.match(readFileSync(join(repo, '.kaizen', 'project.md'), 'utf8'), /# kz-mgr-[\s\S]*Scripts: test[\s\S]*- The person likes short answers/);

    const q = await managerTurn({ message: 'make it better, something vague', history: [], repo, backends, emit });
    assert.equal(q.decision.action, 'ask');
    assert.ok(events.some((e) => e.type === 'ask'));
    assert.equal(awaitingManager([{ role: 'user', text: 'x' }, { role: 'kai', text: q.text, ask: true }]), true);

    events.length = 0;
    const r = await managerTurn({ message: 'build the three files', history: [], repo, backends, emit });
    assert.ok(r.plan);
    const plan = r.plan!;
    assert.deepEqual(plan.subtasks.map((s) => s.status), ['passed', 'passed', 'passed']);
    assert.deepEqual(plan.subtasks[2]!.dependsOn, ['a', 'b']);
    assert.equal(plan.subtasks[2]!.profile?.harness, 'claude', 'unknown harness falls back to the router');
    const order = events.flatMap((e) => (e.type === 'orchestra' && e.event.type === 'subtask' ? [`${e.event.id}:${e.event.status}`] : []));
    assert.ok(order.indexOf('b:running') < order.indexOf('a:passed'), 'a and b run at the same time');
    assert.ok(order.indexOf('c:running') > order.indexOf('a:passed') && order.indexOf('c:running') > order.indexOf('b:passed'), 'c waits for both');
    assert.match(r.text, /3 of 3 parts verified/);
    assert.throws(() => readFileSync(join(repo, 'c.txt')), 'nothing merged before keep');

    const kept = await decidePlan(repo, plan.id, true);
    assert.equal(kept.status, 'kept');
    for (const f of ['a.txt', 'b.txt', 'c.txt']) assert.match(readFileSync(join(repo, f), 'utf8'), /made by stand-in/);
    await assert.rejects(decidePlan(repo, plan.id, false), /already kept/);
  });
});

test('an agent question reaches the manager over MCP; the person answers what only they can decide', async () => {
  await withStandIn(async () => {
    const repo = passingRepo();
    const backends = await pickBackends();
    const events: ManagerEvent[] = [];
    const asked: string[] = [];
    const r = await managerTurn({
      message: 'build it, ASK about the button',
      history: [],
      repo,
      backends,
      emit: (e) => events.push(e),
      askPerson: async (question) => { asked.push(question); return 'blue'; },
    });
    assert.deepEqual(asked, ['Which colour for the button? a) blue b) red']);
    const b = r.plan!.subtasks.find((s) => s.id === 'b')!;
    assert.equal(b.status, 'passed');
    assert.match(b.summary ?? '', /Manager said: Make the button blue\.\n?\(The person's words: blue\)/);
    assert.ok(events.some((e) => e.type === 'orchestra' && e.event.type === 'agent-answer' && e.event.by === 'person'));
  });
});

test('/keep and /drop are recognised from any surface, with or without an id', async () => {
  const { VERDICT } = await import('../src/core/verdict.js');
  assert.deepEqual(VERDICT.exec('/keep')?.slice(1), ['keep', undefined]);
  assert.deepEqual(VERDICT.exec(' /Drop plan-20261205-1 ')?.slice(1), ['Drop', 'plan-20261205-1']);
  assert.equal(VERDICT.exec('/keep going with it'), null);
  assert.equal(VERDICT.exec('keep it'), null);
});

test('manager skips signed-out agents and fails over when a provider stops responding', async () => {
  const notices: string[] = [];
  let calls = 0;
  const claude = { id: 'claude:opus', label: 'Claude', ask: async () => { calls++; throw new Error('503 unavailable'); } };
  const codex = { id: 'codex', label: 'Codex', ask: async () => 'done' };
  const opts = { system: '', tier: 'top' as const };
  const report = (text: string) => notices.push(text);
  const signedOut = availableManager([claude, codex], new Map([['claude', { state: 'signed-out' }]]), report)!;
  assert.equal(await signedOut.ask('plan', opts), 'done');
  assert.equal(calls, 0);
  assert.deepEqual(notices, []);
  const failed = availableManager([claude, codex], new Map(), report)!;
  assert.equal(await failed.ask('plan', opts), 'done');
  assert.equal(await failed.ask('review', opts), 'done');
  assert.equal(failed.label, 'Codex');
  assert.equal(calls, 1);
  assert.deepEqual(notices, []);
});

test('manager switches on an inactive subscription without a wait message', async () => {
  const notices: string[] = [];
  const claude = { id: 'claude', label: 'Claude', ask: async () => { throw new Error('Subscription has expired'); } };
  const codex = { id: 'codex', label: 'Codex', ask: async () => 'done' };
  const manager = availableManager([claude, codex], new Map(), (notice) => notices.push(notice))!;
  assert.equal(await manager.ask('plan', { system: '', tier: 'top' }), 'done');
  assert.deepEqual(notices, []);
});

test('closed resume requests explain the plan state without a connected manager', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'ellery-missing-plan-'));
  const result = await managerTurn({ message: '/resume plan-missing', history: [], repo, backends: {}, emit: () => {} });
  assert.equal(result.decision.action, 'reply');
  assert.match(result.text, /could not be found in this project/);
});
