import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compile } from '../regex.js';

const same = (pattern, text) => {
  const m = new RegExp(pattern).exec(text);
  assert.deepEqual(compile(pattern).exec(text), m && { index: m.index, groups: [...m] }, `/${pattern}/ on ${JSON.stringify(text)}`);
};

test('syntax, one thing at a time', () => {
  for (const [p, ...texts] of [
    ['', 'abc', ''], ['^$', '', 'a'], ['a.c', 'a\nc abc', 'a\u2028c'], ['[^a-c]+', 'abcxyz'], ['[\\d_-]+', 'ab-1_2'], ['[\\]a]+', 'x]a]'], ['[a-]+', 'b-a'],
    ['[.*+]+', 'a.*+b'], ['\\.\\*\\(', 'a.*('], ['\\bfoo\\b', 'afoo foo', 'foo'], ['\\Boo', 'oo foo'], ['\\s+\\S', 'a \u00a0\tb'], ['[^\\s\\w]', 'a b!'], ['\\n\\t', '\n\t'],
    ['a{2}', 'aaa', 'a'], ['a{2,}', 'baaaa'], ['a{1,2}', 'aaa'], ['a{0,2}b', 'aaab'], ['a{0}b', 'ab'], ['<.+?>', '<a><b>'], ['<.+>', '<a><b>'], ['a??b', 'ab'], ['a{1,3}?', 'aaa'],
    ['(a|ab)(c|bcd)(d*)', 'abcd'], ['(?:(a)|(b)|(c))+', 'abc'], ['(?:(a)|b)*', 'ab'], ['((a)|(b))+c', 'abac'], ['(a|)(b|)', 'b', 'ab'], ['(|a)b', 'ab'], ['(z)((a+)?(b+)?(c))*', 'zaacbbbcac'],
    ['(a+)(a+)', 'aaaa'], ['(a+?)(a+)', 'aaaa'], ['(?:(\\w+),?)+$', 'x,yy,zzz'], ['^a|b$', 'cab'], ['(^a|b)+', 'xbbab'], ['(?:a|b)+?c', 'xababc'], ['(\\d+)-(\\d+)?', '12-'],
  ]) for (const t of texts) same(p, t);
});

test('the same match as JavaScript for thousands of random patterns', () => {
  let seed = 7;
  const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >> 8) % n; };
  /** A random pattern, and whether it can match empty text. */
  const make = (depth) => {
    const options = Array.from({ length: rnd(4) === 0 ? 2 + rnd(2) : 1 }, () => {
      const parts = Array.from({ length: rnd(8) === 0 ? 0 : 1 + rnd(3) }, () => {
        const k = rnd(depth ? 10 : 6);
        let part = k < 4 ? { p: 'abc'[rnd(3)], empty: false } : k === 4 ? { p: ['.', '[ab]', '[^a]', '\\w'][rnd(4)], empty: false } : k === 5 ? { p: ['^', '$', '\\b', '\\B'][rnd(4)], empty: true, fixed: true } : make(depth - 1);
        if (k > 5) part = { p: `(${rnd(3) ? '' : '?:'}${part.p})`, empty: part.empty };
        if (part.empty || rnd(5) > 1) return part;
        const q = ['*', '+', '?', '{2}', '{1,}', '{0,2}', '{1,3}'][rnd(7)];
        return { p: part.p + q + (rnd(3) ? '' : '?'), empty: ['*', '?', '{0,2}'].includes(q) };
      });
      return { p: parts.map((x) => x.p).join(''), empty: parts.every((x) => x.empty) };
    });
    return { p: options.map((x) => x.p).join('|'), empty: options.some((x) => x.empty) };
  };
  for (let i = 0; i < 6000; i++) {
    const { p } = make(3);
    for (let j = 0; j < 4; j++) same(p, Array.from({ length: rnd(9) }, () => 'aabbc d'[rnd(7)]).join(''));
  }
});

test('time grows with the text, not faster', () => {
  const long = 'a'.repeat(100_000);
  for (const [p, text, found] of [['(a+)+b', long, false], ['(a|aa)+$', `${long}b`, false], ['(?:a*)b', long, false], ['(.*)(.*)(.*)x', long, false], ['a{1,20}b', long, false], ['(\\w+\\s?)+!', long, false], ['(a+)+$', long, true]]) {
    const t = Date.now();
    assert.equal(compile(p).exec(text) !== null, found, p);
    assert.ok(Date.now() - t < 5000, `/${p}/ took ${Date.now() - t} ms`);
  }
});

test('patterns that make no sense are refused', () => {
  for (const p of ['(a', 'a)', '[a', '*a', 'a**', 'a|+', '(?:', '(*a)', '[b-a]', 'a{2,1}', '+', 'a{2}{3}']) assert.throws(() => compile(p), SyntaxError, p);
});
