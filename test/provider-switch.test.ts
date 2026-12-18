import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { test } from 'node:test';
import { ProviderSwitches } from '../src/daemon/provider-switch.js';

const claude = { id: 'claude:opus', label: 'Claude' };
const grok = { id: 'xai:grok-4.7', label: 'Grok' };
const local = { id: 'ollama:qwen3', label: 'Local Ollama' };
const request = { from: claude, to: grok };

async function prompt(switches: ProviderSwitches): Promise<string> {
  for (let attempt = 0; attempt < 100; attempt++) {
    const first = switches.requests()[0];
    if (first) return first.id;
    await setTimeout(10);
  }
  assert.fail('No provider switch request appeared');
}

test('provider approval is shared by concurrent requests and remembered per direction', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ellery-switch-'));
  process.env.KAIZEN_HOME = dir;
  const switches = new ProviderSwitches(dir);
  const a = switches.approve(request);
  const b = switches.approve({ ...request, to: { id: 'grok', label: 'Grok Build' } });
  const id = await prompt(switches);
  await setTimeout(20);
  assert.equal(switches.requests().length, 1);
  assert.equal(await switches.answer(id, 'always-allow'), true);
  assert.deepEqual(await Promise.all([a, b]), [true, true]);
  assert.equal(await new ProviderSwitches(dir).approve(request), true);
  assert.equal(await switches.answer(id, 'deny-once'), false);
  const reverse = switches.approve({ from: grok, to: claude });
  assert.equal(await switches.answer(await prompt(switches), 'deny-once'), true);
  assert.equal(await reverse, false);
  const again = switches.approve({ from: grok, to: claude });
  assert.equal(await switches.answer(await prompt(switches), 'always-deny'), true);
  assert.equal(await again, false);
  const enableAuto = switches.approve({ from: grok, to: local });
  assert.equal(await switches.answer(await prompt(switches), 'allow-and-auto'), true);
  assert.equal(await enableAuto, true);
  assert.equal((await switches.settings()).mode, 'auto');
  assert.equal(await new ProviderSwitches(dir).approve({ from: grok, to: claude }), false);
  assert.equal(await switches.approve({ from: grok, to: local }), true);
});

test('cancelled work withdraws an unanswered provider switch', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ellery-switch-'));
  process.env.KAIZEN_HOME = dir;
  const switches = new ProviderSwitches(dir);
  const ac = new AbortController();
  const answer = switches.approve({ ...request, signal: ac.signal });
  await prompt(switches);
  ac.abort();
  assert.equal(await answer, false);
  assert.deepEqual(switches.requests(), []);
});

test('interactive clients are notified when a switch starts and is cancelled', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ellery-provider-interactive-'));
  process.env.KAIZEN_HOME = dir;
  const states: string[][] = [];
  const switches = new ProviderSwitches(dir, () => states.push(switches.requests().map((r) => r.id)));
  const controller = new AbortController();
  const result = switches.approve({ ...request, signal: controller.signal });
  const id = await prompt(switches);
  controller.abort();
  assert.equal(await result, false);
  assert.deepEqual(states, [[id], []]);
});
