import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Builder } from '../builder.js';

const tick = (ms = 2) => new Promise((r) => setTimeout(r, ms));
/** A builder that notes which rules ran. */
function make(inputs, rules) {
  const b = new Builder();
  const ran = [];
  for (const [k, v] of Object.entries(inputs)) b.setInput(k, v);
  for (const [name, fn] of Object.entries(rules)) b.rule(name, async (x) => { ran.push(name); return fn(x); });
  return { b, took: () => ran.splice(0) };
}
const inTime = (p) => { let t; return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error('it hangs')), 2000); })]).finally(() => clearTimeout(t)); };

test('an equal result stops the work there', async () => {
  const { b, took } = make({ n: 1 }, {
    sign: ({ input }) => ({ s: Math.sign(input('n')), list: [1] }),
    text: async ({ need }) => `sign ${(await need('sign')).s}`,
  });
  assert.equal(await b.build('text'), 'sign 1');
  took();
  b.setInput('n', 5);
  assert.equal(await b.build('text'), 'sign 1');
  assert.deepEqual(took(), ['sign']);
  b.setInput('n', -5);
  b.setInput('n', 5);
  await b.build('text');
  assert.deepEqual(took(), []);
});

test('compares with what this rule got, also when others were built in between', async () => {
  const { b, took } = make({ n: 1 }, {
    low: ({ input }) => input('n') * 10,
    x: async ({ need }) => (await need('low')) + 1,
    y: async ({ need }) => (await need('low')) + 2,
  });
  await b.build('x');
  b.setInput('n', 2);
  await b.build('y');
  took();
  assert.equal(await b.build('x'), 21);
  assert.deepEqual(took(), ['x']);
  b.setInput('n', 3);
  await b.build('y');
  b.setInput('n', 2);
  took();
  assert.equal(await b.build('x'), 21);
  assert.deepEqual(took(), ['low'], 'x got 20 last time and gets 20 now');
});

test('a rule that is no longer needed is not run to check it', async () => {
  const { b, took } = make({ mode: 'file', path: 'ok' }, {
    file: ({ input }) => { if (input('path') !== 'ok') throw new Error('no such file'); return 'from file'; },
    page: async ({ need, input }) => (input('mode') === 'file' ? need('file') : 'plain'),
    mode: ({ input }) => input('mode'),
    page2: async ({ need }) => ((await need('mode')) === 'file' ? need('file') : 'plain'),
  });
  await b.build('page');
  await b.build('page2');
  took();
  b.setInput('mode', 'none');
  b.setInput('path', 'gone');
  assert.equal(await b.build('page'), 'plain');
  assert.equal(await b.build('page2'), 'plain');
  assert.deepEqual(took(), ['page', 'mode', 'page2']);
  b.setInput('path', 'elsewhere');
  await b.build('page2');
  assert.deepEqual(took(), [], 'what it used only in an earlier run no longer counts');
});

test('each rule runs once while builds overlap, and independent ones run side by side', async () => {
  let now = 0;
  let most = 0;
  const slow = async () => { most = Math.max(most, ++now); await tick(10); now--; return 1; };
  const { b, took } = make({}, {
    base: async () => { await tick(); return 1; },
    l: async (x) => { await x.need('base'); return slow(); },
    r: async (x) => { await x.need('base'); return slow(); },
    top: async ({ need }) => { const [l, r] = await Promise.all([need('l'), need('r')]); return l + r; },
  });
  assert.deepEqual(await Promise.all([b.build('top'), b.build('l'), b.build('top')]), [2, 1, 2]);
  assert.deepEqual(took().sort(), ['base', 'l', 'r', 'top']);
  assert.equal(most, 2);
});

test('failures: once per build, the same error, catchable, and tried again next time', async () => {
  const boom = new Error('boom');
  let broken = true;
  const { b, took } = make({}, {
    bad: async () => { await tick(); if (broken) throw boom; return 'fine'; },
    p: ({ need }) => need('bad'),
    q: async ({ need }) => { try { return await need('bad'); } catch (err) { return `caught ${err.message}`; } },
    both: async ({ need }) => { const got = await Promise.allSettled([need('p'), need('q')]); return got.map((g) => g.value ?? g.reason.message); },
  });
  await assert.rejects(b.build('p'), (err) => err === boom);
  took();
  assert.deepEqual(await b.build('both'), ['boom', 'caught boom']);
  assert.deepEqual(took().sort(), ['bad', 'both', 'p', 'q']);
  broken = false;
  assert.deepEqual(await b.build('both'), ['fine', 'fine']);
  took();
  await b.build('both');
  assert.deepEqual(took(), []);
});

test('a rule that starts to fail reaches the rules above it', async () => {
  const { b } = make({ ok: true }, {
    low: ({ input }) => { if (!input('ok')) throw new Error('down'); return 1; },
    top: async ({ need }) => need('low').catch(() => 'backup'),
  });
  assert.equal(await b.build('top'), 1);
  b.setInput('ok', false);
  assert.equal(await b.build('top'), 'backup');
  b.setInput('ok', true);
  assert.equal(await b.build('top'), 1);
});

test('a rule that failed runs again, also when everything is back as it was before', async () => {
  const { b, took } = make({ n: 1 }, { r: ({ input }) => { if (input('n') === 2) throw new Error('two'); return input('n'); } });
  await b.build('r');
  b.setInput('n', 2);
  await assert.rejects(b.build('r'), /two/);
  b.setInput('n', 1);
  took();
  assert.equal(await b.build('r'), 1);
  assert.deepEqual(took(), ['r']);
});

test('circles never hang, whoever starts them', async () => {
  const wait = (...names) => async ({ need }) => { await tick(); return Promise.all(names.map((n) => need(n))); };
  const { b } = make({}, { a: wait('b'), b: wait('c'), c: wait('a'), self: wait('self'), x: wait('y', 'z'), y: wait('z'), z: wait('x') });
  const circle = /cycle: (a -> b -> c -> a|b -> c -> a -> b|c -> a -> b -> c)$/;
  for (const r of await inTime(Promise.allSettled([b.build('a'), b.build('b'), b.build('c')]))) assert.match(r.reason.message, circle);
  await assert.rejects(inTime(b.build('self')), /cycle: self -> self$/);
  await assert.rejects(inTime(b.build('x')), /cycle: /);
  await assert.rejects(b.build('nowhere'), /nowhere/);
});

test('a circle that appears later is found too, and one that goes away is forgotten', async () => {
  const { b } = make({ loop: false }, {
    a: async ({ need }) => { await tick(); return need('b'); },
    b: async ({ need, input }) => (input('loop') ? need('a') : 1),
  });
  assert.equal(await b.build('a'), 1);
  b.setInput('loop', true);
  await assert.rejects(inTime(b.build('a')), /cycle: /);
  await assert.rejects(inTime(b.build('b')), /cycle: /);
  b.setInput('loop', false);
  assert.equal(await inTime(b.build('a')), 1);
});

test('a wide diamond needs no time to look for circles', async () => {
  const rules = { r0: () => 1 };
  for (let i = 1; i < 60; i++) rules[`r${i}`] = async ({ need }) => { const [x, y] = await Promise.all([need(`r${i - 1}`), need(`r${Math.max(0, i - 2)}`)]); return (x + y) % 1000; };
  const { b, took } = make({}, rules);
  await inTime(b.build('r59'));
  assert.equal(took().length, 60);
});

test('values are not shared, and inputs cannot change during a build', async () => {
  const { b } = make({ list: [1] }, {
    low: async ({ input }) => { await tick(); const l = input('list'); l.push(2); return l; },
    m: async ({ need }) => { (await need('low')).push(3); return 0; },
    n: async ({ need }) => need('low'),
    top: async ({ need }) => { await need('m'); return need('n'); },
  });
  const p = b.build('top');
  assert.throws(() => b.setInput('list', [5]));
  const got = await p;
  assert.deepEqual(got, [1, 2]);
  got.push(9);
  assert.deepEqual(await b.build('n'), [1, 2]);
  b.setInput('list', [5]);
  assert.deepEqual(await b.build('top'), [5, 2]);
});
