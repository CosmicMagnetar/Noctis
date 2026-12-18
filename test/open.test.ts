import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/core/config.js';
import { route, setRandom } from '../src/core/router.js';

const all = new Set(['claude', 'codex', 'opencode', 'aider', 'goose']);

test('open first: an open agent takes the part even when Claude is installed', () => {
  setRandom(() => 0.99);
  const p = route('implement', all, { ...DEFAULT_CONFIG, preferOpen: true });
  assert.equal(p.harness, 'opencode');
  const off = route('implement', all, { ...DEFAULT_CONFIG });
  assert.notEqual(off.harness, 'aider', 'without preferOpen the defaults stand');
});

test('open first reaches agents the defaults do not name', () => {
  setRandom(() => 0.99);
  const p = route('implement', new Set(['claude', 'aider']), { ...DEFAULT_CONFIG, preferOpen: true });
  assert.equal(p.harness, 'aider');
});

test('exploration now and then hands the part to another open agent, and says why', () => {
  const seq = [0.05, 0.6];
  setRandom(() => seq.shift() ?? 0.99);
  const p = route('implement', all, { ...DEFAULT_CONFIG, preferOpen: true });
  assert.ok(['aider', 'goose'].includes(p.harness));
  assert.match(p.why ?? '', /trying it out/);
  setRandom(Math.random);
});
