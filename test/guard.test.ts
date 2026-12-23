import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { offloadHint, parallelFor, parallelLimit, pressureOf, requestStop, startGuard } from '../src/core/guard.js';

const GB = 1024 ** 3;
process.env.KAIZEN_HOME = mkdtempSync(join(tmpdir(), 'ellery-guard-'));

test('guard: an 8 GB machine runs two parts at once, a big one is not held back', () => {
  assert.equal(parallelFor(8 * GB), 2);
  assert.equal(parallelFor(16 * GB), 3);
  assert.equal(parallelFor(64 * GB), 6);
  assert.equal(parallelFor(192 * GB), 8);
  assert.equal(parallelLimit(undefined, 8 * GB), 2);
  assert.equal(parallelLimit(12, 8 * GB), 12, 'the person\'s setting wins');
});

test('guard: memory pressure by absolute and relative free memory', () => {
  assert.equal(pressureOf(4 * GB, 8 * GB), 'ok');
  assert.equal(pressureOf(0.7 * GB, 8 * GB), 'tight');
  assert.equal(pressureOf(0.3 * GB, 8 * GB), 'critical');
  assert.equal(pressureOf(3 * GB, 128 * GB), 'tight');
  assert.equal(pressureOf(6 * GB, 128 * GB), 'ok', 'a big machine is not held back');
});

test('guard: tight memory allows one part; critical twice pauses; noctis stop stops', async () => {
  let free = 0.7 * GB;
  let critical = 0;
  let stopped = 0;
  const g = startGuard({ intervalMs: 10, total: 8 * GB, free: async () => free, onCritical: () => critical++, onStop: () => stopped++ });
  await g.ready;
  assert.equal(g.pressure, 'tight');
  assert.equal(g.allowed(2, 0), true);
  assert.equal(g.allowed(2, 1), false);
  free = 0.2 * GB;
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(critical >= 1);
  await requestStop();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(g.stopped, true);
  assert.equal(stopped, 1);
  g.close();
});

test('offload hint only when parts wait and no machine is linked', () => {
  assert.equal(offloadHint(2, 3, 0), undefined);
  assert.equal(offloadHint(5, 3, 1), undefined);
  assert.match(offloadHint(5, 3, 0) ?? '', /2 wait.*noctis link/);
});

test('guard: a slow probe cannot overlap or change pressure after close', async () => {
  let finish!: (bytes: number) => void;
  const probe = new Promise<number>((resolve) => { finish = resolve; });
  let calls = 0;
  const g = startGuard({ intervalMs: 5, free: () => { calls++; return probe; } });
  await new Promise((resolve) => setTimeout(resolve, 30));
  g.close();
  finish(0);
  await g.ready;
  assert.equal(calls, 1);
  assert.equal(g.pressure, 'ok');
});

test('guard: a failed memory probe does not lift the limit', async () => {
  let fail = false;
  const g = startGuard({ intervalMs: 5, total: 8 * GB, free: async () => { if (fail) throw new Error('no reading'); return 0.9 * GB; } });
  await g.ready;
  assert.equal(g.pressure, 'tight');
  fail = true;
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(g.pressure, 'tight');
  g.close();
});
