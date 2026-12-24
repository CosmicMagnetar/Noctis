import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JsonError, JsonStream } from './stream.js';

const bytes = (text) => new TextEncoder().encode(text);

test('values come out as soon as they are complete', () => {
  const got = [];
  const s = new JsonStream((v) => got.push(v));
  s.write(bytes('{"a": [1, "é'));
  assert.deepEqual(got, []);
  s.write(bytes('"]} 12'));
  assert.deepEqual(got, [{ a: [1, 'é'] }]);
  s.write(bytes(' '));
  assert.deepEqual(got, [{ a: [1, 'é'] }, 12]);
  s.end();
});

test('an error says where', () => {
  const s = new JsonStream(() => undefined);
  s.write(bytes('[1, '));
  assert.throws(() => s.write(bytes(' ]')), (err) => err instanceof JsonError && err.offset === 5);
});
