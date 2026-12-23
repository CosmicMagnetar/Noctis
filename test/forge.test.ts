import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadAgents, saveAgent } from '../src/agents/registry.js';
import { DEFAULT_CONFIG } from '../src/core/config.js';
import { chooseEngine, forge, listForged, pickSpecialist, routeOrForge, specialistBrief } from '../src/core/forge.js';
import { NoHarnessError, route } from '../src/core/router.js';
import type { HarnessId } from '../src/core/types.js';

async function withHome<T>(fn: (home: string) => Promise<T>): Promise<T> {
  const old = { home: process.env.KAIZEN_HOME, ollama: process.env.KAIZEN_NO_OLLAMA };
  const home = mkdtempSync(join(tmpdir(), 'kz-forge-'));
  process.env.KAIZEN_HOME = home;
  process.env.KAIZEN_NO_OLLAMA = '1';
  try {
    await loadAgents();
    return await fn(home);
  } finally {
    if (old.home === undefined) delete process.env.KAIZEN_HOME;
    else process.env.KAIZEN_HOME = old.home;
    if (old.ollama === undefined) delete process.env.KAIZEN_NO_OLLAMA;
    else process.env.KAIZEN_NO_OLLAMA = old.ollama;
    await loadAgents();
  }
}

/** A stand-in OpenAI-compatible server that answers with whatever `reply` returns. */
async function fakeModel(reply: (body: any) => string): Promise<{ server: Server; url: string; seen: any[] }> {
  const seen: any[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = JSON.parse(raw);
      seen.push(body);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: reply(body) } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  return { server, url: `http://127.0.0.1:${port}/v1`, seen };
}

test('forge: picks a specialist from the words of the task, else from its kind', () => {
  assert.equal(pickSpecialist('turn sales.csv into a monthly chart', 'implement').slug, 'data');
  assert.equal(pickSpecialist('write a blog post about our launch', 'implement').slug, 'writer');
  assert.equal(pickSpecialist('translate the README into Hindi', 'mechanical').slug, 'translator');
  assert.equal(pickSpecialist('why is the cache slow', 'explain').slug, 'explainer');
  const brief = specialistBrief(pickSpecialist('make a logo', 'implement'));
  assert.match(brief, /graphic designer/);
  assert.match(brief, /Work only inside the current folder/);
});

test('router: when no default agent is here, the next agent by priority takes the work', () => {
  const gemini = route('implement', new Set<HarnessId>(['gemini']), DEFAULT_CONFIG);
  assert.equal(gemini.harness, 'gemini');
  const review = route('review', new Set<HarnessId>(['hermes']), DEFAULT_CONFIG);
  assert.equal(review.harness, 'hermes');
  assert.equal(review.readOnly, true);
  assert.throws(() => route('implement', new Set<HarnessId>(), DEFAULT_CONFIG), NoHarnessError);
});

test('forge: with a full agent available, a makeshift specialist is that agent plus a written role', async () => {
  await withHome(async () => {
    const available = new Set<HarnessId>(['codex', 'claude']);
    const p = await routeOrForge('implement', 'analyse q3.csv', available, DEFAULT_CONFIG, undefined, { forgeHint: { role: 'a data analyst' } });
    assert.equal(p.harness, 'claude', 'the strongest agent by priority');
    assert.match(p.brief ?? '', /For this task you are a data analyst/);
    assert.equal(p.forged, 'forged-data-analyst');
    const again = await forge({ task: 'analyse q4.csv', kind: 'implement', available, role: 'a data analyst' });
    assert.equal(again.agent.uses, 2, 'reused, not rebuilt');
    assert.equal((await listForged()).length, 1);
  });
});

test('forge: with nothing installed, Noctis says what to install in plain words', async () => {
  await withHome(async () => {
    await assert.rejects(routeOrForge('implement', 'build a todo app', new Set(), DEFAULT_CONFIG), /Install one of these/);
    await assert.rejects(routeOrForge('implement', 'x', new Set(), { ...DEFAULT_CONFIG, forge: false }), NoHarnessError);
  });
});

test('forge: a chat-only model becomes a makeshift agent that writes files, never outside its folder', async () => {
  const { server, url, seen } = await fakeModel(() =>
    [
      'Here you go.',
      '```file:report/summary.md\n# Sales\nUp 12%.\n```',
      '```file:../escape.txt\nnope\n```',
      'Handoff: wrote the summary; assumed the totals are in USD.',
    ].join('\n'),
  );
  try {
    await withHome(async (home) => {
      await saveAgent('chatty', { name: 'Chatty', api: { endpoint: url, model: 'tiny-1' } });
      await loadAgents();
      const available = new Set<HarnessId>(['chatty']);
      assert.deepEqual(await chooseEngine(available), { type: 'api', endpoint: url, model: 'tiny-1', apiKeyEnv: undefined, label: 'Chatty' });

      const forged: string[] = [];
      const p = await routeOrForge('implement', 'write a launch announcement from notes.txt', available, DEFAULT_CONFIG, undefined, { onForge: (a) => forged.push(a.id) });
      assert.equal(p.harness, 'forged-writer-tiny-1');
      assert.deepEqual(forged, ['forged-writer-tiny-1']);
      assert.ok(available.has('forged-writer-tiny-1'), 'the new agent joins the pool');
      const script = join(home, 'forged', 'forged-writer-tiny-1', 'run.mjs');
      assert.ok(existsSync(script));
      assert.match(readFileSync(join(home, 'forged', 'forged-writer-tiny-1', 'prompt.md'), 'utf8'), /plain-spoken writer/);

      // Next time the router finds it without forging again.
      assert.equal(route('implement', available, DEFAULT_CONFIG).harness, 'forged-writer-tiny-1');

      const work = mkdtempSync(join(tmpdir(), 'kz-forge-work-'));
      writeFileSync(join(work, 'notes.txt'), 'launch date: june 3\n');
      // Async: the stand-in model runs in this process and must keep answering.
      const { stdout: out } = await promisify(execFile)(process.execPath, [script, 'write a launch announcement from notes.txt'], { cwd: work, encoding: 'utf8', timeout: 20_000 });
      assert.equal(readFileSync(join(work, 'report', 'summary.md'), 'utf8'), '# Sales\nUp 12%.\n');
      assert.ok(!existsSync(join(work, '..', 'escape.txt')), 'never writes outside its folder');
      assert.match(out, /Wrote report\/summary\.md/);
      assert.match(out, /Handoff: wrote the summary/);
      assert.match(seen.at(-1).messages[0].content, /plain-spoken writer/);
      assert.match(seen.at(-1).messages[1].content, /launch date: june 3/, 'the files the task names are sent along');
    });
  } finally {
    server.close();
  }
});

test('forge: a job none of the known specialists fits gets a role a model writes for it', async () => {
  const { designSpecialist } = await import('../src/core/forge.js');
  const good = await designSpecialist('turn my receipt photos into a budget', async (_p, system) => {
    assert.match(system, /JSON only/);
    return 'Sure: {"role":"a household bookkeeper","instructions":"Read each receipt. Group spending by month and category. Save a table as budget.md."}';
  });
  assert.equal(good?.role, 'a household bookkeeper');
  assert.equal(good?.slug, 'household-bookkeeper');
  // Unusable or slow answers fall back to the role by task kind.
  assert.equal(await designSpecialist('x', async () => 'no json here'), undefined);
  assert.equal(await designSpecialist('x', async () => '{"role":"bookkeeper","instructions":"too short"}'), undefined);
  assert.equal(await designSpecialist('x', () => new Promise(() => {}), 50), undefined);
  await withHome(async () => {
    const available = new Set<HarnessId>(['claude']);
    const asked: string[] = [];
    const design = async (p: string) => (asked.push(p), '{"role":"a household bookkeeper","instructions":"Read each receipt. Group spending by month and category. Save a table as budget.md."}');
    const { agent } = await forge({ task: 'turn my receipt photos into a budget', kind: 'implement', available, design });
    assert.equal(agent.role, 'a household bookkeeper');
    assert.match(agent.brief, /Group spending by month/);
    // A known specialist or a role the manager named never calls the model.
    await forge({ task: 'translate the README into Hindi', kind: 'implement', available, design });
    await forge({ task: 'anything', kind: 'implement', available, design, role: 'a tax accountant' });
    assert.equal(asked.length, 1);
  });
});
