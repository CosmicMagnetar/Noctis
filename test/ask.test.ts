import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { ask, askJson, loadAskHistory } from '../src/cli/ask.js';

process.env.KAIZEN_ADAPT ??= 'off';
const FAKE_BIN = resolve(process.cwd(), 'test', 'fixtures', 'bin');

function repo(): string {
  const r = mkdtempSync(join(tmpdir(), 'kz-ask-'));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: r });
  git('init', '-q'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
  writeFileSync(join(r, '.gitignore'), '.kaizen/\n');
  git('add', '-A'); git('commit', '-qm', 'init');
  mkdirSync(join(r, '.kaizen'));
  writeFileSync(join(r, '.kaizen', 'config.json'), JSON.stringify({ verify: 'true', manager: { approve: 'ask' } }));
  return r;
}

test('noctis ask: proposes, keeps the conversation, then "start" runs the plan; --json says what to do next', async () => {
  const old = process.env.PATH;
  process.env.PATH = [FAKE_BIN, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter);
  try {
    const r = repo();
    const lines: string[] = [];
    const first = await ask('scenario overlap', { repo: r, json: true, log: (l) => lines.push(l) });
    const j1 = askJson(first.result) as any;
    assert.equal(j1.action, 'proposal');
    assert.equal(j1.next, 'start');
    assert.ok(j1.subtasks.length >= 1);
    assert.equal((await loadAskHistory(r)).at(-1)?.proposal, true, 'the proposal is remembered for the next call');

    const second = await ask('start', { repo: r, log: (l) => lines.push(l) });
    const j2 = askJson(second.result) as any;
    assert.equal(j2.action, 'ran');
    assert.equal(j2.plan.passed, true);
    assert.equal(second.exitCode, 0);
    assert.ok(lines.some((l) => /passed/.test(l)), 'progress goes to the log, not the answer');

    const fresh = await ask('scenario overlap', { repo: r, fresh: true, json: true, log: () => {} });
    assert.equal((askJson(fresh.result) as any).action, 'proposal');
    assert.equal((await loadAskHistory(r)).length, 2, '--new starts the conversation over');
  } finally {
    process.env.PATH = old;
  }
});
