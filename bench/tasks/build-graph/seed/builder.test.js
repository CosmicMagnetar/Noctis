import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Builder } from './builder.js';

test('runs a rule again only when something it used has changed', async () => {
  const b = new Builder();
  const ran = [];
  b.setInput('text', 'a b');
  b.setInput('other', 1);
  b.rule('words', async ({ input }) => { ran.push('words'); return input('text').split(' '); });
  b.rule('count', async ({ need }) => { ran.push('count'); return (await need('words')).length; });
  assert.equal(await b.build('count'), 2);
  b.setInput('other', 2);
  assert.equal(await b.build('count'), 2);
  assert.deepEqual(ran, ['count', 'words']);
  b.setInput('text', 'a b c');
  assert.equal(await b.build('count'), 3);
  assert.equal(ran.length, 4);
});

test('a circle is an error, not a hang', async () => {
  const b = new Builder();
  b.rule('a', async ({ need }) => need('b'));
  b.rule('b', async ({ need }) => need('a'));
  await assert.rejects(b.build('a'), /cycle: (a -> b -> a|b -> a -> b)/);
});
