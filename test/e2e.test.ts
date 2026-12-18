import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../src/core/config.js';
import { decide } from '../src/core/review.js';
import { executeRun } from '../src/core/run.js';
import { branchChanges } from '../src/core/sessions.js';
import { RunStore } from '../src/core/store.js';
import { createHandler } from '../src/daemon/server.js';
import { initRepo } from '../src/init/init.js';

// A stand-in `claude` that speaks stream-json and fixes the bug, so the whole loop runs without a login.
const FAKE_BIN = resolve(process.cwd(), 'test', 'fixtures', 'bin');

function sampleRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), 'kz-e2e-'));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo });
  git('init', '-q');
  git('config', 'user.email', 't@t');
  git('config', 'user.name', 't');
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }));
  writeFileSync(join(repo, 'slug.js'), "export function slugify(s) {\n  return s.toLowerCase().replace(/ /g, '-');\n}\n");
  writeFileSync(
    join(repo, 'slug.test.js'),
    "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { slugify } from './slug.js';\ntest('p', () => assert.equal(slugify('  Hello,   World!! '), 'hello-world'));\n",
  );
  git('add', '-A');
  git('commit', '-qm', 'init');
  return repo;
}

test('a run isolates, lets the agent work, verifies independently, and merges only on keep', async () => {
  const oldPath = process.env.PATH;
  process.env.PATH = FAKE_BIN + delimiter + oldPath;
  try {
    const repo = sampleRepo();
    await initRepo(repo);
    execFileSync('git', ['add', '-A'], { cwd: repo });
    execFileSync('git', ['commit', '-qm', 'kaizen init'], { cwd: repo });
    const config = await loadConfig(repo);
    const states: string[] = [];
    const run = await executeRun({ repo, task: 'Fix the failing slugify test', kind: 'debug', profile: { harness: 'claude' }, config, onEvent: (e) => e.state && states.push(e.state) });

    assert.equal(run.status, 'passed');
    assert.equal(run.verify?.passed, true);
    assert.deepEqual(run.diff, { files: 1, insertions: 1, deletions: 1 });
    assert.equal(run.usage?.cachedTokens, 3000);
    assert.ok(states.includes('focused') && states.includes('proud') && states.at(-1) === 'calling');
    const log = (await new RunStore(repo).events(run.id)).map((e) => e.text ?? '');
    assert.ok(log.findIndex((t) => t.startsWith('Read')) < log.findIndex((t) => t.startsWith('Edit')), 'events keep their order');
    // The main checkout is untouched until a person keeps the run.
    assert.match(readFileSync(join(repo, 'slug.js'), 'utf8'), /replace\(\/ \/g/);

    const beforeKeep = await branchChanges(repo, run.baseBranch!, run.branch!);
    const kept = await decide(repo, run.id, true);
    assert.ok(kept.keptChanges);
    assert.deepEqual(await branchChanges(repo, kept.keptChanges.base, kept.keptChanges.head), beforeKeep);
    assert.equal((await new RunStore(repo).get(run.id))?.keptChanges?.head, kept.keptChanges.head);
    const handler = createHandler(repo, 'fixture-token');
    const server = createServer((req, res) => void handler(req, res));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const port = (server.address() as { port: number }).port;
      const response = await fetch(`http://127.0.0.1:${port}/api/sessions/${run.id}/changes`, {
        headers: { authorization: 'Bearer fixture-token' },
      });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { branch: run.branch, ...beforeKeep });
      const itemUrl = `http://127.0.0.1:${port}/api/sessions/${run.id}`;
      assert.equal((await fetch(itemUrl)).status, 401);
      const item = await fetch(itemUrl, { headers: { authorization: 'Bearer fixture-token' } });
      assert.equal(item.status, 200);
      assert.equal((await item.json()).status, 'kept');
    } finally {
      await new Promise<void>((finish) => server.close(() => finish()));
    }
    assert.match(readFileSync(join(repo, 'slug.js'), 'utf8'), /a-z0-9/);
    assert.equal((await new RunStore(repo).get(run.id))?.status, 'kept');
    assert.doesNotMatch(execFileSync('git', ['worktree', 'list'], { cwd: repo }).toString(), /kaizen\//);
    await assert.rejects(decide(repo, run.id, false), /already kept/);
  } finally {
    process.env.PATH = oldPath;
  }
});

test('a run whose agent says its change was refused fails instead of passing with nothing changed', async () => {
  const oldPath = process.env.PATH;
  process.env.PATH = FAKE_BIN + delimiter + oldPath;
  try {
    const repo = sampleRepo();
    const run = await executeRun({ repo, task: 'BLOCKED write notes.md', kind: 'implement', profile: { harness: 'claude' }, config: { ...(await loadConfig(repo)), verify: undefined } });
    assert.equal(run.status, 'failed');
    assert.equal(run.diff?.files, 0);
    assert.match(run.blocked ?? '', /couldn't create notes\.md/);
  } finally {
    process.env.PATH = oldPath;
  }
});
