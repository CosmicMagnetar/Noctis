import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { repliesToKai } from '../src/core/turn.js';
import { adapt, emptyPerson, forcedMode, loadPerson, noteFinished, noteMessage, personLine, personReport, resetPerson, sizeOf, traits, updatePerson } from '../src/core/adapt.js';

process.env.KAIZEN_HOME = mkdtempSync(join(tmpdir(), 'kz-adapt-'));
const on = { agents: 2 };

test('small clear work is done solo; big, vague or outward work goes to the manager', () => {
  const p = emptyPerson();
  for (const t of ['Fix the typo in README.md', 'rename getUser to fetchUser', 'add a --json flag to the list command']) assert.equal(adapt(t, p, on).mode, 'solo', t);
  for (const t of ['Redesign the whole app and make everything better', 'make it nicer', 'fix this', 'migrate the database to postgres and update auth', 'email the three people who replied', 'do the thing', '- add login\n- add signup\n- write tests\n- deploy']) assert.equal(adapt(t, p, on).mode, 'team', t);
  assert.equal(adapt('Fix the typo in README.md', p, { agents: 2, needsManager: true }).mode, 'team');
  assert.equal(adapt('Fix the typo in README.md', p, { agents: 0 }).mode, 'team');
  assert.equal(sizeOf('Redesign the whole app and make everything better').size, 'large');
  // Inline numbered parts and an explicit split are planned, even with one file named.
  const parts = 'Grow textkit in four independent parts, one per agent: (1) slugify(text), (2) truncate(text, n), (3) wordFrequency(text), (4) a CLI bin/textkit.js. Keep npm test passing.';
  assert.equal(sizeOf(parts).size, 'large');
  assert.equal(adapt(parts, p, on).mode, 'team');
  assert.equal(adapt('add slugify and split the tests across Codex and Hermes', p, on).mode, 'team');
});

test('the person can force a shape', () => {
  assert.deepEqual(forcedMode('/solo redesign the app'), { mode: 'solo', message: 'redesign the app' });
  assert.deepEqual(forcedMode('/team fix a typo'), { mode: 'team', message: 'fix a typo' });
  assert.equal(forcedMode('/solution').mode, undefined);
  assert.equal(adapt('redesign everything', emptyPerson(), { ...on, force: 'solo' }).mode, 'solo');
});

test('results change the shape: failing solo goes back to the manager, unsplit medium work stops being planned', () => {
  const p = emptyPerson();
  const small = { mode: 'solo' as const, size: 'small' as const };
  for (let i = 0; i < 3; i++) noteFinished(p, small, { passed: false, tokens: 100, parts: 1 });
  assert.equal(adapt('Fix the typo in README.md', p, on).mode, 'team');
  for (let i = 0; i < 6; i++) noteFinished(p, small, { passed: true, tokens: 100, parts: 1 });
  assert.equal(adapt('Fix the typo in README.md', p, on).mode, 'solo', 'and it recovers');

  const medium = 'add a dark mode toggle, write tests and document the new setting in the help page';
  assert.equal(sizeOf(medium).size, 'medium');
  assert.equal(adapt(medium, p, on).mode, 'team');
  for (let i = 0; i < 5; i++) noteFinished(p, { mode: 'team', size: 'medium' }, { passed: true, tokens: 900, parts: 1 });
  assert.equal(adapt(medium, p, on).mode, 'solo');
});

test('traits need evidence and reach the manager as one line', () => {
  const p = emptyPerson();
  assert.equal(personLine(p), '');
  for (let i = 0; i < 8; i++) noteMessage(p, 'a', [{ role: 'kai', text: 'Which?', ask: true }], false, false);
  for (let i = 0; i < 8; i++) noteMessage(p, 'start', [{ role: 'kai', text: 'plan', proposal: true }], true, false);
  const labels = traits(p).map((t) => t.label);
  assert.ok(labels.includes('Trusts Kai\'s first option'));
  assert.ok(labels.includes('Starts plans as they are'));
  assert.match(personLine(p), /^The person .*\.$/);
});

test('only counts are stored, parallel updates are kept, and reset forgets', async () => {
  await Promise.all(Array.from({ length: 10 }, () => updatePerson((p) => noteMessage(p, 'my secret project name', [], false, false))));
  const p = await loadPerson();
  assert.equal(p.messages.n, 10);
  assert.doesNotMatch(JSON.stringify(p), /secret/);
  await updatePerson((x) => noteFinished(x, { mode: 'solo', size: 'small' }, { passed: true, tokens: 500, parts: 1 }));
  assert.deepEqual(personReport(await loadPerson()).modes, [{ mode: 'solo', size: 'small', runs: 1, passedPct: 100, avgTokens: 500, kept: 0 }]);
  await resetPerson();
  assert.equal((await loadPerson()).messages.n, 0);
});

test('team mode only for work that splits: a chain of dependent code parts runs as one part', async () => {
  const { chainToSolo, planWidth } = await import('../src/core/adapt.js');
  const chain = [
    { id: 'a', title: 'Schema', prompt: 'make the schema', files: ['db.sql'] },
    { id: 'b', title: 'API', prompt: 'build the API', dependsOn: ['a'], files: ['api.ts'] },
    { id: 'c', title: 'Page', prompt: 'build the page', dependsOn: ['b'] },
  ];
  assert.equal(planWidth(chain), 1);
  const one = chainToSolo(chain)!;
  assert.equal(one.title, 'Schema, then API, then Page');
  assert.match(one.prompt, /Step 1: Schema[\s\S]*Step 2: API[\s\S]*Step 3: Page/);
  assert.deepEqual(one.files, ['db.sql', 'api.ts']);
  assert.deepEqual(one.dependsOn, []);

  const fan = [chain[0]!, { ...chain[1]! }, { ...chain[2]!, dependsOn: ['a'] }];
  assert.equal(planWidth(fan), 2);
  assert.equal(chainToSolo(fan), undefined, 'parts that can run at once stay a team');
  assert.equal(chainToSolo([chain[0]!, { ...chain[1]!, harness: 'codex' }, { ...chain[2]!, harness: 'claude' }]), undefined, 'different agents chosen on purpose stay apart');
  assert.equal(chainToSolo([chain[0]!, { ...chain[1]!, job: 'task' }]), undefined, 'a non-code step stays its own part');
  assert.equal(chainToSolo([chain[0]!]), undefined);
});

test('a message about the plan Kai is talking about stays in that conversation', () => {
  const agents = ['claude', 'codex'];
  const held = [{ role: 'user' as const, text: 'Review the app, then fix it' }, { role: 'kai' as const, text: 'Codex is out until 7:54 PM, so I am holding all three parts.' }];
  for (const t of ["Codex's limit has reset. Give me the three-part plan now, ready to start", 'do the review part first', 'build it again', 'fix it with Claude instead']) assert.ok(repliesToKai(t, held, agents), t);
  for (const t of ['Fix the typo in README.md', 'rename getUser to fetchUser']) assert.equal(repliesToKai(t, held, agents), false, `${t}: a new small job`);
  assert.equal(repliesToKai('add a plan page to the site', [], agents), false, 'nothing was said yet');
});
