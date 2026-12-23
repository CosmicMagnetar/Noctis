import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { kaiCells, mascotPalette, useMascot } from '../src/cli/kai.js';
import { startAskServer } from '../src/core/ask.js';
import { KAI_MASCOT, loadMascot, mascotFile, parseMascot } from '../src/core/mascot.js';
import { registerPlan, REPORT_NOTE, replyForPerson, takeInbox, type LivePart, type SteerEvent, type SteerNote } from '../src/core/steer.js';
import { CSP, createApp } from '../src/daemon/app.js';
import { CHECK_TOOL, handleRpc } from '../src/daemon/mcp.js';
import { createHandler } from '../src/daemon/server.js';

function repo(name: string): string {
  const r = mkdtempSync(join(tmpdir(), `kz-${name}-`));
  execFileSync('git', ['init', '-q'], { cwd: r });
  writeFileSync(join(r, 'package.json'), JSON.stringify({ name, scripts: { test: 'node -e 0' } }));
  return r;
}

async function withServer(fn: (base: string, auth: Record<string, string>) => Promise<void>): Promise<void> {
  const old = process.env.KAIZEN_HOME;
  process.env.KAIZEN_HOME = mkdtempSync(join(tmpdir(), 'kz-office-home-'));
  const main = repo('office');
  const handler = createApp(main, 'tok', (r) => createHandler(r, 'tok'));
  const server: Server = createServer((q, s) => void handler(q, s));
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  try {
    await fn(`http://127.0.0.1:${(server.address() as { port: number }).port}`, { authorization: 'Bearer tok', 'content-type': 'application/json' });
  } finally {
    server.close();
    useMascot();
    if (old === undefined) delete process.env.KAIZEN_HOME;
    else process.env.KAIZEN_HOME = old;
  }
}

/** A plan as orchestrate() registers it, with one running and one waiting part. */
function fakePlan(id: string) {
  const parts: Record<string, LivePart> = {
    ui: { id: 'ui', title: 'Build the page', status: 'running', harness: 'codex' },
    api: { id: 'api', title: 'Add the route', status: 'pending', harness: 'claude' },
  };
  const events: SteerEvent[] = [];
  const stopped: string[] = [];
  const inbox = new Map<string, SteerNote[]>();
  const emit = (e: SteerEvent) => { events.push(e); };
  const unregister = registerPlan({
    id,
    part: (p) => parts[p],
    interrupt: (p) => { if (parts[p]?.status !== 'running') return false; stopped.push(p); return true; },
    inbox,
    emit,
  });
  return { parts, events, stopped, inbox, emit, unregister };
}

test('office endpoints: interrupt, ask and report reach a running part; others are refused', async () => {
  await withServer(async (base, headers) => {
    const plan = fakePlan('plan-office-1');
    try {
      const url = (part: string, action = '') => `${base}/api/plans/plan-office-1/parts/${part}${action}`;
      assert.equal((await fetch(url('ui', '/interrupt'), { method: 'POST' })).status, 401, 'needs the token');

      const ask = await fetch(url('ui', '/ask'), { method: 'POST', headers, body: JSON.stringify({ text: 'What is the hard part?' }) });
      assert.equal(ask.status, 202);
      assert.equal(((await ask.json()) as { queued: number }).queued, 1);
      assert.equal((await fetch(url('ui', '/ask'), { method: 'POST', headers, body: JSON.stringify({ text: '  ' }) })).status, 400, 'an empty question is refused');

      const report = await fetch(url('ui', '/report'), { method: 'POST', headers, body: '{}' });
      assert.equal(report.status, 202);
      assert.equal(plan.inbox.get('ui')!.length, 2);
      assert.equal(plan.inbox.get('ui')![1]!.text, REPORT_NOTE);

      const got = (await (await fetch(url('ui'), { headers })).json()) as { part: LivePart; live: boolean; waiting: number; events: unknown[] };
      assert.equal(got.part.title, 'Build the page');
      assert.equal(got.live, true);
      assert.equal(got.waiting, 2);
      assert.deepEqual(got.events, []);

      // The agent's next check-in empties the inbox and tells it what to do.
      const text = takeInbox(plan, 'ui');
      assert.match(text, /The person asks you, through Kai: What is the hard part\?/);
      assert.match(text, /For the person:/);
      assert.match(text, /report now/);
      assert.equal(takeInbox(plan, 'ui'), '', 'delivered once');

      assert.equal((await fetch(url('api', '/ask'), { method: 'POST', headers, body: JSON.stringify({ text: 'hi' }) })).status, 409, 'a waiting part cannot be asked yet');
      assert.equal((await fetch(url('api', '/interrupt'), { method: 'POST', headers })).status, 409);
      assert.equal((await fetch(url('nope', '/report'), { method: 'POST', headers })).status, 404);

      const stop = await fetch(url('ui', '/interrupt'), { method: 'POST', headers });
      assert.equal(stop.status, 200);
      assert.deepEqual(plan.stopped, ['ui']);
      assert.deepEqual(plan.events.map((e) => e.action), ['ask', 'report', 'delivered', 'interrupt']);
    } finally {
      plan.unregister();
    }
    assert.equal((await fetch(`${base}/api/plans/plan-office-1/parts/ui/report`, { method: 'POST', headers })).status, 409, 'a finished plan is not running');
  });
});

test('check_in: the MCP tool and the ask server hand agents their inbox', async () => {
  const list = (await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, async () => 'x')) as any;
  assert.deepEqual(list.result.tools.map((t: { name: string }) => t.name), ['ask_manager', CHECK_TOOL.name]);
  const call = (await handleRpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'check_in', arguments: {} } }, async () => 'x', async () => 'Report now.')) as any;
  assert.equal(call.result.content[0].text, 'Report now.');

  const box = new Map([['ui', 'Kai asks for a report now.']]);
  const ask = await startAskServer(async () => 'manager answer', (id) => box.get(id) ?? '');
  try {
    const spec = ask.spec('ui');
    const post = (body: object) => fetch(ask.url, { method: 'POST', headers: { authorization: `Bearer ${spec.env!.KAIZEN_ASK_TOKEN}` }, body: JSON.stringify(body) }).then((r) => r.json() as Promise<{ answer: string }>);
    assert.equal((await post({ checkIn: true, subtask: 'ui' })).answer, 'Kai asks for a report now.');
    assert.match((await post({ checkIn: true, subtask: 'other' })).answer, /Nothing new/);
    assert.equal((await post({ question: 'tabs?', subtask: 'ui' })).answer, 'manager answer');
  } finally {
    await ask.close();
  }
  assert.equal(replyForPerson('For the person: the hard part is the cache.'), 'the hard part is the cache.');
  assert.equal(replyForPerson('Should I use tabs?'), undefined);
});

test('mascot: Kai by default, saved to ~/.kaizen/mascot.json, served to the app, and back to Kai', async () => {
  await withServer(async (base, headers) => {
    const first = (await (await fetch(`${base}/api/mascot`, { headers })).json()) as { mascot: typeof KAI_MASCOT; parts: Record<string, string[]> };
    assert.deepEqual(first.mascot, KAI_MASCOT, 'Kai is the default');
    assert.ok(first.parts.hair?.includes('bun'));
    assert.ok(first.parts.hair?.includes('twintails') && first.parts.accessory?.includes('beanie'), 'the pixel mascot\'s new hair and hat');

    const legacy = { kind: 'custom', name: 'Kai', body: 'round', hair: 'spiky', eyes: 'big', accessory: 'cat-ears',
      colors: { hair: '#4a7bff', skin: '#ffe4d4', outfit: '#263460', eyes: '#5fd4ff' } };
    const old = await fetch(`${base}/api/mascot`, { method: 'POST', headers, body: JSON.stringify(legacy) });
    assert.equal(old.status, 200);
    assert.deepEqual(loadMascot(), KAI_MASCOT, 'the retired preset loads as the current built-in portrait');
    assert.ok(existsSync(mascotFile()), 'reading the preset does not rewrite the user file');

    const mine = { kind: 'custom', name: 'Pip', body: 'bean', hair: 'bun', eyes: 'spark', accessory: 'glasses', colors: { hair: '#E86A92', skin: '#f6cfae', outfit: '#2f7d5b', eyes: '#4c9a5b' } };
    const saved = await fetch(`${base}/api/mascot`, { method: 'POST', headers, body: JSON.stringify(mine) });
    assert.equal(saved.status, 200);
    assert.ok(existsSync(mascotFile()));
    const onDisk = JSON.parse(readFileSync(mascotFile(), 'utf8'));
    assert.equal(onDisk.name, 'Pip');
    assert.equal(onDisk.colors.hair, '#e86a92', 'colours are normalised');
    assert.equal(loadMascot().hair, 'bun');
    assert.equal(((await (await fetch(`${base}/api/mascot`, { headers })).json()) as { mascot: { name: string } }).mascot.name, 'Pip');

    // The terminal face wears the same colours.
    useMascot(loadMascot());
    const fg = kaiCells('idle').flat().map((c) => c.fg);
    assert.ok(fg.includes('#e86a92'), 'hair colour reaches the terminal sprite');
    assert.ok(!fg.includes('#4a7bff'), "Kai's blue is gone");

    for (const bad of [{ ...mine, hair: 'mohawk' }, { ...mine, colors: { ...mine.colors, eyes: 'red; background:url(x)' } }, { ...mine, name: '' }]) {
      assert.equal((await fetch(`${base}/api/mascot`, { method: 'POST', headers, body: JSON.stringify(bad) })).status, 400);
    }

    const back = await fetch(`${base}/api/mascot`, { method: 'POST', headers, body: JSON.stringify(KAI_MASCOT) });
    assert.equal(back.status, 200);
    assert.equal(existsSync(mascotFile()), false, 'choosing Kai removes the file');
    assert.deepEqual(loadMascot(), KAI_MASCOT);
  });
  assert.deepEqual(mascotPalette(KAI_MASCOT).b, '#4a7bff');
  assert.equal(parseMascot({ ...KAI_MASCOT, name: '<b>Pip</b>' }).name, 'bPip/b', 'angle brackets are stripped');
  assert.throws(() => parseMascot({ ...KAI_MASCOT, name: '<>' }), /name/);
});

test('the office files are served under the same strict policy and write no inline styles', async () => {
  await withServer(async (base) => {
    const page = await fetch(`${base}/`);
    assert.equal(page.headers.get('content-security-policy'), CSP);
    const html = await page.text();
    for (const id of ['id="office"', 'id="agent-panel"', 'src="/office.js"', 'href="/office.css"', 'src="/map.js"', 'href="/map.css"']) assert.ok(html.includes(id), id);
    assert.match(html, /Customize Kai’s anime portrait/);
    assert.match(html, /id="office-looks-sheet"/);
    assert.doesNotMatch(html, / style="/);
    for (const f of ['office.js', 'mascot.js', 'map.js']) {
      const r = await fetch(`${base}/${f}`);
      assert.equal(r.status, 200, f);
      assert.match(r.headers.get('content-type') ?? '', /javascript/);
      const js = await r.text();
      assert.doesNotThrow(() => new Function(js), f);
      assert.doesNotMatch(js, /style=|setAttribute\('style'|\.style\.cssText|innerHTML\s*=.*<script/, `${f}: no inline styles or scripts`);
    }
    const css = await fetch(`${base}/office.css`);
    assert.match(css.headers.get('content-type') ?? '', /text\/css/);
    assert.match(await css.text(), /prefers-reduced-motion: no-preference/, 'animations only when motion is welcome');
    const board = await fetch(`${base}/map.css`);
    assert.match(board.headers.get('content-type') ?? '', /text\/css/);
    assert.match(await board.text(), /prefers-reduced-motion: no-preference/, 'the whiteboard animates only when motion is welcome');
  });
});

test('voice calls require an explicit development opt-in on the app host', async () => {
  const previous = process.env.NOCTIS_EXPERIMENTAL_CALLS;
  const paths = ['/api/call', '/api/voice/engines', '/api/voice/speak'];
  try {
    delete process.env.NOCTIS_EXPERIMENTAL_CALLS;
    await withServer(async (base, headers) => {
      const flags = await fetch(base + '/features.js');
      assert.equal(flags.headers.get('cache-control'), 'no-store');
      assert.equal(await flags.text(), '');
      for (const path of paths) {
        assert.equal((await fetch(base + path, { method: 'POST', headers, body: '{}' })).status, 404);
      }
      assert.equal((await fetch(base + '/api/voice', { headers })).status, 200, 'message dictation stays available');
    });
    process.env.NOCTIS_EXPERIMENTAL_CALLS = '1';
    await withServer(async (base, headers) => {
      assert.match(await (await fetch(base + '/features.js')).text(), /voiceCalls.*true/);
      assert.equal((await fetch(base + '/api/call', { method: 'POST', headers, body: '{}' })).status, 400);
    });
  } finally {
    if (previous === undefined) delete process.env.NOCTIS_EXPERIMENTAL_CALLS;
    else process.env.NOCTIS_EXPERIMENTAL_CALLS = previous;
  }
});

test('office, voice and phone are off for a new person and named one by one to try them', async () => {
  const { enabled } = await import('../src/core/features.js');
  for (const f of ['office', 'voice', 'phone'] as const) {
    assert.equal(enabled(f, {}), false);
    assert.equal(enabled(f, { NOCTIS_EXPERIMENTAL: f }), true);
    assert.equal(enabled(f, { NOCTIS_EXPERIMENTAL: 'all' }), true);
  }
  assert.equal(enabled('phone', { NOCTIS_EXPERIMENTAL: 'office, voice' }), false);
  const previous = process.env.NOCTIS_EXPERIMENTAL;
  try {
    process.env.NOCTIS_EXPERIMENTAL = 'office,phone';
    await withServer(async (base) => {
      const js = await (await fetch(base + '/features.js')).text();
      assert.match(js, /dataset\.office = 'true'/);
      assert.match(js, /dataset\.phone = 'true'/);
      assert.doesNotMatch(js, /voiceCalls/);
    });
  } finally {
    if (previous === undefined) delete process.env.NOCTIS_EXPERIMENTAL;
    else process.env.NOCTIS_EXPERIMENTAL = previous;
  }
});
