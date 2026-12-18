import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = fileURLToPath(new URL('../notes.js', import.meta.url));
const fresh = () => join(mkdtempSync(join(tmpdir(), 'notes-')), 'notes.json');
const run = (file, ...args) => {
  const r = spawnSync(process.execPath, [app, ...args], { env: { ...process.env, NOTES_FILE: file }, encoding: 'utf8' });
  return { out: r.stdout.trim(), err: r.stderr.trim(), code: r.status };
};

test('add, list, done, rm, with stable ids', () => {
  const f = fresh();
  assert.equal(run(f, 'list').out, 'No notes.');
  assert.equal(run(f, 'add', 'buy', 'milk').out, 'Added #1');
  assert.equal(run(f, 'add', 'call mum', '--tag', 'family', '--tag', 'today').out, 'Added #2');
  assert.equal(run(f, 'list').out, '#1 [ ] buy milk\n#2 [ ] call mum #family #today');
  assert.equal(run(f, 'done', '1').out, 'Done #1');
  assert.equal(run(f, 'list').out, '#2 [ ] call mum #family #today');
  assert.equal(run(f, 'list', '--all').out, '#1 [x] buy milk\n#2 [ ] call mum #family #today');
  assert.equal(run(f, 'rm', '2').out, 'Removed #2');
  assert.equal(run(f, 'add', 'later').out, 'Added #3', 'ids are never reused');
});

test('tags and search', () => {
  const f = fresh();
  run(f, 'add', 'Read the Rust book', '--tag', 'learn');
  run(f, 'add', 'rust meetup notes');
  run(f, 'add', 'groceries', '--tag', 'home');
  run(f, 'done', '2');
  assert.equal(run(f, 'list', '--tag', 'learn').out, '#1 [ ] Read the Rust book #learn');
  assert.equal(run(f, 'list', '--tag', 'nope').out, 'No notes.');
  assert.equal(run(f, 'search', 'RUST').out, '#1 [ ] Read the Rust book #learn\n#2 [x] rust meetup notes');
  assert.equal(run(f, 'search', 'rust', 'book').out, '#1 [ ] Read the Rust book #learn');
});

test('errors go to stderr with exit code 1', () => {
  const f = fresh();
  for (const args of [['frobnicate'], [], ['done', '9'], ['rm'], ['add']]) {
    const r = run(f, ...args);
    assert.equal(r.code, 1, args.join(' '));
    assert.equal(r.out, '');
    assert.ok(r.err.length > 0);
  }
});
