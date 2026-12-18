import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CAST, EXPRESSIONS, FOR_ACTIVITY, faceCells, flatten, lookOf } from '../src/cli/face.js';
import { KAI_EXPR, kaiCells, terminalKaiCells, useMascot } from '../src/cli/kai.js';
import { KAI_MASCOT } from '../src/core/mascot.js';

const key = (cells: ReturnType<typeof faceCells>) => JSON.stringify(cells);

test('path data flattens relative, implicit and curved commands', () => {
  const [tri] = flatten('M30 46 24 12l30 20z');
  assert.deepEqual(tri![0], [30, 46]);
  assert.deepEqual(tri![1], [24, 12], 'numbers after M are an implicit L');
  assert.deepEqual(tri![2], [54, 32], 'l is relative');
  assert.deepEqual(tri!.at(-1), [30, 46], 'z closes back to the start');
  const brows = flatten('M40 76q8-8 16 0M72 76q8-8 16 0');
  assert.equal(brows.length, 2, 'two subpaths');
  assert.deepEqual(brows[1]!.at(-1), [88, 76]);
  const [wobble] = flatten('M56 94q3-3 6 0t6 0 6 0');
  assert.deepEqual(wobble!.at(-1), [74, 94], 't repeats');
  const [arc] = flatten('M104 108a4 4 0 0 0 8 0');
  assert.ok(arc!.some(([, y]) => y > 111), 'the arc bulges down to its radius');
  assert.ok(Math.abs(arc!.at(-1)![0] - 112) < 1e-6);
});

test('every expression of every face rasterizes to its own picture, at the TUI sizes', () => {
  for (const who of Object.keys(CAST)) {
    for (const [cols, rows, bust] of [[16, 8, false], [36, 16, true], [32, 15, true]] as const) {
      const seen = new Set<string>();
      for (const e of EXPRESSIONS) {
        const cells = faceCells(CAST[who]!, e, cols, rows, bust);
        assert.equal(cells.length, rows);
        for (const l of cells) assert.equal(l.length, cols);
        for (const c of cells.flat()) if (c.ch !== ' ') assert.match(c.fg ?? '', /^#[0-9a-f]{6}$/);
        seen.add(key(cells));
      }
      assert.equal(seen.size, EXPRESSIONS.length, `${who} ${cols}x${rows}: all ${EXPRESSIONS.length} expressions differ`);
    }
  }
});

test('the rig keeps step with ui/face.js', () => {
  const js = readFileSync(new URL('../../ui/face.js', import.meta.url), 'utf8');
  for (const e of EXPRESSIONS) assert.ok(js.includes(`'${e}'`), `${e} is an expression in ui/face.js too`);
  for (const [who, c] of Object.entries(CAST)) assert.ok(js.includes(`hair: '${c.hair}'`), `${who}'s hair matches`);
  for (const [a, e] of Object.entries(FOR_ACTIVITY)) assert.ok(js.includes(`${a}: '${e}'`), `${a} maps to ${e} in both`);
});

test('terminal Kai is the vector face: emotes, activity expressions and the person\'s mascot', () => {
  useMascot(KAI_MASCOT);
  try {
    assert.equal(key(kaiCells('thinking')), key(faceCells(CAST.kai!, 'think', 16, 8)));
    assert.equal(key(kaiCells('search')), key(faceCells(CAST.kai!, 'search', 16, 8)), 'an expression name works directly');
    assert.equal(new Set(Object.values(KAI_EXPR)).size, 9, 'nine emotes, nine faces');
    assert.equal(kaiCells('idle', 'large').length, 16);
    assert.equal(kaiCells('idle', 'portrait')[0]!.length, 32);
    const colors = kaiCells('idle').flat().flatMap((c) => [c.fg, c.bg]);
    assert.ok(colors.includes(CAST.kai!.hair), "Kai's hair");
    assert.ok(colors.includes(CAST.kai!.eyes), 'eyes survive at 16 cells');

    const pip = { ...KAI_MASCOT, kind: 'custom' as const, name: 'Pip', hair: 'bun' as const, accessory: 'glasses' as const, colors: { hair: '#e86a92', skin: '#f0c8a8', outfit: '#204030', eyes: '#30a060' } };
    assert.equal(lookOf(pip).style, 'buns');
    useMascot(pip);
    const mine = kaiCells('happy', 'large').flat().flatMap((c) => [c.fg, c.bg]);
    assert.ok(mine.includes('#e86a92') && mine.includes('#204030'), 'hair and outfit colours reach the terminal');
    assert.ok(!mine.includes(CAST.kai!.hair));
  } finally {
    useMascot();
  }
});

test('terminal Kai keeps every illustrated expression distinct', () => {
  useMascot(KAI_MASCOT);
  try {
    for (const size of ['small', 'portrait', 'large', 'detailed', 'full'] as const) {
      const frames = EXPRESSIONS.map((expression) => key(terminalKaiCells(expression, size)));
      assert.equal(new Set(frames).size, EXPRESSIONS.length);
      assert.notEqual(frames[0], key(kaiCells('idle', size)));
    }
    assert.strictEqual(terminalKaiCells('proud', 'portrait'), terminalKaiCells('cheer', 'portrait'));
  } finally {
    useMascot();
  }
});

test('the portrait ships pre-drawn layers for every expression and hairstyle', () => {
  const source = readFileSync(new URL('../../ui/portrait-layers.js', import.meta.url), 'utf8');
  const window = {} as { noctisPortraitLayers?: {
    head: Record<string, string>; hair: Record<string, [string, string]>;
    expression: Record<string, Record<string, string>>;
  } };
  new Function('window', source)(window);
  const atlas = window.noctisPortraitLayers!;
  assert.deepEqual(Object.keys(atlas.head).sort(), ['bean', 'boxy', 'round', 'tall']);
  assert.equal(new Set(Object.values(atlas.hair).map((layers) => layers.join(''))).size, 7);
  for (const [eyes, expressions] of Object.entries(atlas.expression)) {
    for (const expression of EXPRESSIONS) assert.ok(expressions[expression], `${eyes} / ${expression}`);
  }
  assert.ok(atlas.hair.spiky?.[1].includes('M19 68'), 'the custom atlas includes Kai’s original sweep silhouette');
});
