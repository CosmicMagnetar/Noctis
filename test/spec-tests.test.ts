import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { codeReviewPrompt, reviewCode } from '../src/core/check.js';
import { quote, runSpecTests, specRunner, writeSpecTests } from '../src/core/spec-tests.js';

/** Tests written from the request by a model that never saw the solution. */
test('a file name is quoted the way the system shell reads it', () => {
  assert.equal(quote('test\\a b.js', 'win32'), '"test\\a b.js"', 'cmd.exe takes single quotes literally');
  assert.equal(quote("it's.js", 'linux'), `'it'\\''s.js'`);
});

test('it runs one extra test file only where the way to do so is clear', () => {
  assert.equal(specRunner(['a.js', 'test/a.test.js'], { scripts: { test: 'node --test' } })?.command('test/x.test.js'), `node --test ${quote('test/x.test.js')}`);
  assert.equal(specRunner(['src/a.ts', 'src/a.test.ts'], { devDependencies: { vitest: '3' } })?.dir, 'src');
  assert.equal(specRunner(['a.py', 'tests/test_a.py'], undefined, 'python -m pytest -q')?.ext, '.py');
  assert.equal(specRunner(['src/a.ts', 'src/a.test.ts'], { scripts: { test: 'tsc && node --test dist' } }), undefined, 'needs a build first');
  assert.equal(specRunner(['main.go'], undefined, 'go test ./...'), undefined);
});

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'noctis-spec-'));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: dir });
  writeFileSync(join(dir, 'package.json'), '{"type":"module","scripts":{"test":"node --test"}}');
  writeFileSync(join(dir, 'half.js'), 'export const half = () => { throw new Error("todo"); };\n');
  git('init', '-q'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't'); git('add', '-A'); git('commit', '-qm', 'seed');
  return dir;
}
const CODE = "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { half } from './half.js';\ntest('rounds up', () => assert.equal(half(3), 2));";

test('the writer sees the code from before the change, and the tests leave nothing behind', async (t) => {
  const old = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT; // a nested `node --test` would otherwise report to us and always exit 0
  t.after(() => { if (old !== undefined) process.env.NODE_TEST_CONTEXT = old; });
  const dir = repo();
  writeFileSync(join(dir, 'half.js'), 'export const half = (n) => Math.floor(n / 2); // the solution\n');
  let seen = '';
  const writer = { id: 'w', label: 'w', ask: async (p: string) => { seen = p; return `\`\`\`js\n${CODE}\n\`\`\``; } };
  const spec = await writeSpecTests(writer, { repo: dir, ref: 'HEAD', task: 'half(n) in half.js rounds up' });
  assert.match(seen, /todo/);
  assert.doesNotMatch(seen, /the solution/);
  const bad = await runSpecTests(dir, spec!);
  assert.equal(bad.passed, false);
  assert.match(bad.tail, /rounds up/);
  writeFileSync(join(dir, 'half.js'), 'export const half = (n) => Math.ceil(n / 2);\n');
  assert.equal((await runSpecTests(dir, spec!)).passed, true);
  assert.deepEqual(readdirSync(dir).filter((f) => f.includes('noctis')), []);
  const prompt = codeReviewPrompt('t', ['c'], '', '+x', false, undefined, { code: spec!.code, result: bad });
  assert.match(prompt, /FAILED[\s\S]*decide who is right[\s\S]*rounds up/);
});

test('no usable answer means no extra check, never a held-up part', async () => {
  const dir = repo();
  const say = (text: string) => ({ id: 'w', label: 'w', ask: async () => { if (!text) throw new Error('down'); return text; } });
  for (const text of ['NONE', '```js\nconst x = 1;\n```', '']) assert.equal(await writeSpecTests(say(text), { repo: dir, ref: 'HEAD', task: 'half.js' }), undefined);
});

const fileDiff = (name: string, lines: number) => `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -1 +1,${lines} @@\n${`+// ${name} line\n`.repeat(lines)}`;

test('the reviewer sees a change of ordinary size in full', async () => {
  // The benchmark's sheet-recalc: 17,498 characters, cut before the file the task was about.
  const diff = fileDiff('evaluate.js', 900) + fileDiff('sheet.js', 40);
  assert.ok(diff.length > 17_498);
  let seen = '';
  await reviewCode({ id: 'j', label: 'j', ask: async (p) => { seen = p; return '{}'; } }, { task: 't', diff, tested: true });
  assert.ok(seen.includes(diff));
  assert.doesNotMatch(seen, /not shown/);
});

test('a change too big to show loses the ends of its biggest files, never a whole file', () => {
  const small = fileDiff('sheet.js', 10);
  const diff = fileDiff('a-big.js', 2000) + fileDiff('b-big.js', 2000) + small;
  const prompt = (tested: boolean) => codeReviewPrompt('t', ['c'], '', diff, false, 10_000, undefined, tested);
  for (const name of ['a-big.js', 'b-big.js']) assert.match(prompt(true), new RegExp(`diff --git a/${name}`));
  assert.ok(prompt(true).includes(small), 'the small file is whole');
  assert.equal(prompt(true).match(/characters of this file's diff are not shown/g)?.length, 2);
  assert.ok(prompt(true).length < 11_500);
  assert.match(prompt(true), /not a reason to fail/);
  assert.doesNotMatch(prompt(false), /not a reason to fail/, 'without tests the review is the only check, so it stays strict');
});
