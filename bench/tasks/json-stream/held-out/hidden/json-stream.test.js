import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JsonError, JsonStream } from '../stream.js';

const bytes = (x) => (typeof x === 'string' ? new TextEncoder().encode(x) : Uint8Array.from(x));
let seed = 21;
const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >> 8) % n; };

/** Everything that happens: the values, then the offset of the error if there is one. */
function read(input, cuts) {
  const data = bytes(input);
  const events = [];
  const s = new JsonStream((v) => events.push(v));
  let error;
  try {
    let from = 0;
    for (const to of [...cuts, data.length]) { s.write(data.subarray(from, to)); from = to; }
    s.end();
  } catch (err) {
    if (!(err instanceof JsonError)) throw err;
    error = err.offset;
  }
  return { events, error };
}
const everyByte = (input) => Array.from({ length: bytes(input).length }, (_, i) => i);

test('the same as JSON.parse, however the bytes are cut', () => {
  for (const text of ['{"__proto__": {"x": 1}, "a": 2}', '{"a":1,"b":2,"a":3}', '"\\ud83d\\ude00 \\ud800 \\u00e9\\/\\b"', '"é€😀\u2028\u007f"', '[-0, 0.1e-7, 1E400, 12345678901234567890, -1.5e+3]', '[]', '{}', '[[],{},[{}]]', ' [ 1 , { "a" : null } ]\r\n\t', '""', '{"":""}', 'true', '-0', '{"constructor":1,"toString":[false]}']) {
    const want = [JSON.parse(text)];
    assert.deepEqual(read(text, []), { events: want, error: undefined }, text);
    assert.deepEqual(read(text, everyByte(text)), { events: want, error: undefined }, text);
    assert.deepEqual(Object.keys(read(text, []).events[0] ?? {}), Object.keys(want[0] ?? {}));
    for (let cut = 0; cut <= bytes(text).length; cut++) assert.deepEqual(read(text, [cut]).events, want);
  }
});

test('many values, random ones, in random pieces', () => {
  const make = (depth) => [() => null, () => rnd(2) === 1, () => (rnd(2000) - 1000) / [1, 8, 1e9][rnd(3)], () => ['', 'aé', '😀"\\', '\n\u0001', '\ud800'][rnd(5)],
    () => Array.from({ length: rnd(4) }, () => make(depth - 1)), () => Object.fromEntries(Array.from({ length: rnd(4) }, (_, i) => [`k${i}é`, make(depth - 1)]))][rnd(depth ? 6 : 4)]();
  for (let i = 0; i < 500; i++) {
    const values = Array.from({ length: rnd(5) }, () => make(3));
    const text = values.map((v) => JSON.stringify(v, null, rnd(3))).join([' ', '\n', '\r\n\t'][rnd(3)]);
    const n = bytes(text).length;
    const cuts = Array.from({ length: rnd(6) }, () => rnd(n + 1)).sort((a, b) => a - b);
    assert.deepEqual(read(text, cuts), { events: values, error: undefined }, text);
  }
});

test('a value is given by the write that completes it', () => {
  const got = [];
  const s = new JsonStream((v) => got.push(v));
  const after = (text) => { s.write(bytes(text)); return got.splice(0); };
  assert.deepEqual([after('tru'), after('e'), after(' "a'), after('"'), after(' 1'), after('2'), after('\n[1'), after(']'), after(' 7')], [[], [true], [], ['a'], [], [], [12], [[1]], []]);
  s.end();
  assert.deepEqual(got, [7]);
});

test('errors: at the first byte that cannot be right', () => {
  for (const [input, offset, events = []] of [
    ['[1,]', 3], ['{"a":1,}', 7], ['{a:1}', 1], ['[1 2]', 3], ['{"a" 1}', 5], ['01', 1], ['[01]', 2], ['-a', 1], ['1.a', 2], ['1.e5', 2], ['1e+ ', 3], ['+1', 0], ['.5', 0], ['tru ', 3], ['nul', 3], ['trux', 3], ['1true', 1], ['true1', 4, [true]], ['""1', 2, ['']], ['[]]', 2, [[]]], ['[}', 1], ['{]', 1], ['[1}', 2], [']', 0], [',', 0], ['1,2', 1],
    ['"a\nb"', 2], ['"\\x"', 2], ['"\\u12G4"', 5], ['"abc', 4], ['[1, 2', 5], ['{"a":', 5], ['-', 1], ['1.', 2], ['1e', 2], ['1 [2, x', 6, [1]], ['\ufeff1', 0], ['\u00a01', 0], ["'a'", 0], ['NaN', 0], ['/**/1', 0], ['"\\', 2],
    [[0x22, 0xff], 1], [[0x22, 0xc0, 0x80, 0x22], 1], [[0x22, 0xc3, 0x22], 2], [[0x22, 0xe0, 0x80, 0x80], 2], [[0x22, 0xed, 0xa0, 0x80], 2], [[0x22, 0xf4, 0x90], 2], [[0x22, 0xf5], 1], [[0x22, 0xf0, 0x8f], 2], [[0x22, 0x80], 1], [[0x22, 0xe2, 0x82], 3], [[0x22, 0xe2, 0x82, 0x22], 3],
  ]) for (const cuts of [[], everyByte(input)]) assert.deepEqual(read(input, cuts), { events, error: offset }, JSON.stringify(input));
});

test('nothing at all is a valid stream', () => {
  assert.deepEqual(read('', []), { events: [], error: undefined });
  assert.deepEqual(read(' \n ', [1]), { events: [], error: undefined });
});

test('an error stays, and comes with the write that brings the bad byte', () => {
  const s = new JsonStream(() => undefined);
  s.write(bytes('[1'));
  let first;
  assert.throws(() => s.write(bytes(',]')), (err) => { first = err; return err.offset === 3; });
  assert.throws(() => s.write(bytes('1]')), (err) => err === first);
  assert.throws(() => s.end(), (err) => err === first);
  const e = new JsonStream(() => undefined);
  e.write(bytes('['));
  assert.throws(() => e.end(), (err) => { first = err; return err.offset === 1; });
  assert.throws(() => e.write(bytes(']')), (err) => err === first);
});

test('deep and long input', () => {
  const depth = 100_000;
  const { events: [v], error } = read('['.repeat(depth) + ']'.repeat(depth), [5, depth]);
  assert.equal(error, undefined);
  let n = 0;
  for (let x = v; x; x = x[0]) n++;
  assert.equal(n, depth);
  const text = `["${'long text '.repeat(100_000)}", ${'1,'.repeat(200_000)}2]`;
  const t = Date.now();
  assert.equal(read(text, everyByte(text)).events[0].length, 200_002);
  assert.ok(Date.now() - t < 8000, `took ${Date.now() - t} ms`);
});
