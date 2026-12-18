import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp, uiDir } from '../src/daemon/app.js';
import { createHandler } from '../src/daemon/server.js';
import { DEFAULT_LOOK, loadLooks, LOOK_COLORS, LOOK_PARTS, looksFile, parseLook, saveLook } from '../src/core/looks.js';

const GOOD = { ...DEFAULT_LOOK, hair: 'twintails', eyes: 'sparkle', hat: 'ribbon', top: 'dress', size: 'tall', hairColor: '#E05A7A', blush: false };

function withHome<T>(fn: () => Promise<T>): Promise<T> {
  const old = process.env.KAIZEN_HOME;
  process.env.KAIZEN_HOME = mkdtempSync(join(tmpdir(), 'kz-looks-'));
  return fn().finally(() => { if (old === undefined) delete process.env.KAIZEN_HOME; else process.env.KAIZEN_HOME = old; });
}

test('looks: a look is checked part by part, colours are #rrggbb, left-out parts take the defaults', () => {
  assert.deepEqual(parseLook(GOOD), { ...GOOD, hairColor: '#e05a7a' });
  assert.deepEqual(parseLook({ hair: 'bun' }), { ...DEFAULT_LOOK, hair: 'bun' });
  assert.throws(() => parseLook({ ...GOOD, hat: 'tiara' }), /hat must be one of/);
  // Hats, face extras, things to carry and shoulder pets.
  const kitted = parseLook({ ...GOOD, hat: 'crown', faceExtra: 'mask', carry: 'backpack', pet: 'cat', gearColor: '#3A8FD8', petColor: '#f0a860' });
  assert.equal(kitted.hat, 'crown');
  assert.equal(kitted.faceExtra, 'mask');
  assert.equal(kitted.carry, 'backpack');
  assert.equal(kitted.pet, 'cat');
  assert.equal(kitted.gearColor, '#3a8fd8');
  assert.throws(() => parseLook({ ...GOOD, pet: 'dragon' }), /pet must be one of/);
  assert.throws(() => parseLook({ ...GOOD, carry: 'sword' }), /carry must be one of/);
  assert.equal(parseLook({ ...GOOD }).pet, 'none', 'no pet unless chosen');
  assert.throws(() => parseLook({ ...GOOD, hair: '../x' }), /hair must be one of/);
  assert.throws(() => parseLook({ ...GOOD, eyeColor: 'red' }), /eyeColor colour must look like #4a7bff/);
  assert.throws(() => parseLook({ ...GOOD, skin: '#fff' }), /skin colour/);
  assert.throws(() => parseLook({ ...GOOD, blush: 'yes' }), /blush/);
  assert.throws(() => parseLook([]), /object/);
});

test('looks: a look saved for the old KayKit characters becomes a chibi look', () => {
  const old = parseLook({ head: 'rogue_hooded', body: 'knight', hat: 'wizard', cape: 'mage', prop: 'none', size: 'tall', outfit: '#E05A7A' });
  assert.equal(old.hair, 'short');
  assert.equal(old.top, 'hoodie');
  assert.equal(old.hat, 'beanie');
  assert.equal(old.extra, 'scarf');
  assert.equal(parseLook({ extra: 'glasses' }).glasses, 'round', 'glasses moved from extra to their own part');
  assert.equal(old.size, 'tall');
  assert.equal(old.topColor, '#e05a7a');
  assert.equal(parseLook({ head: 'mage', body: 'mage', outfit: 'nope' }).topColor, DEFAULT_LOOK.topColor);
});

test('looks: saved per agent in ~/.kaizen/looks.json, reset with null, broken entries skipped', () => withHome(async () => {
  assert.deepEqual(loadLooks(), {});
  await saveLook('codex', GOOD);
  await saveLook('kai', { ...GOOD, hair: 'spiky' });
  assert.equal(loadLooks().codex?.hat, 'ribbon');
  assert.equal(loadLooks().kai?.hair, 'spiky');
  assert.deepEqual(Object.keys(await saveLook('codex', null)), ['kai']);
  await assert.rejects(saveLook('../etc', GOOD), /agent name/);
  await assert.rejects(saveLook('Claude Code', GOOD), /agent name/);
  // A hand-edited file with one bad entry keeps the good ones.
  writeFileSync(looksFile(), JSON.stringify({ kai: GOOD, codex: { ...GOOD, top: 'cloud' }, 'BAD ID': GOOD }));
  assert.deepEqual(Object.keys(loadLooks()), ['kai']);
  writeFileSync(looksFile(), '{ not json');
  assert.deepEqual(loadLooks(), {});
}));

test('looks: /api/looks serves, saves and refuses bad input', () => withHome(async () => {
  const r = mkdtempSync(join(tmpdir(), 'kz-looksrepo-'));
  execFileSync('git', ['init', '-q'], { cwd: r });
  writeFileSync(join(r, 'package.json'), JSON.stringify({ name: 'l', scripts: { test: 'node -e 0' } }));
  const handler = createApp(r, 'tok', (x) => createHandler(x, 'tok'));
  const server = createServer((q, s) => void handler(q, s));
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const call = (body?: unknown) => fetch(`${base}/api/looks`, body === undefined
    ? { headers: { authorization: 'Bearer tok' } }
    : { method: 'POST', headers: { authorization: 'Bearer tok', 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const first = await (await call()).json();
    assert.deepEqual(first.looks, {});
    assert.deepEqual(first.parts, JSON.parse(JSON.stringify(LOOK_PARTS)));
    const saved = await (await call({ agent: 'goose', look: GOOD })).json();
    assert.equal(saved.looks.goose.hat, 'ribbon');
    assert.ok(existsSync(looksFile()));
    assert.equal((await call({ agent: 'goose', look: { ...GOOD, extra: 'sword' } })).status, 400);
    assert.equal((await call({ agent: '<script>', look: GOOD })).status, 400);
    assert.deepEqual((await (await call({ agent: 'goose', look: null })).json()).looks, {});
    assert.equal((await fetch(`${base}/api/looks`)).status, 401, 'needs the token');
    // The character kit is big; it goes out gzipped when the browser accepts that.
    const kit = await fetch(`${base}/office3d/models/chibi.glb`, { headers: { 'accept-encoding': 'gzip' } });
    assert.equal(kit.status, 200);
    assert.equal(kit.headers.get('content-encoding'), 'gzip');
    assert.equal(Buffer.from(await kit.arrayBuffer()).subarray(0, 4).toString(), 'glTF', 'unzips to the model');
  } finally {
    server.close();
  }
}));

test('looks: the server allows exactly the chibi parts and colours the office draws, and the 3D editor loads from its own dialog', () => {
  const code = readFileSync(join(uiDir(), 'chibi.js'), 'utf8');
  const block = (name: string, end: string) => { const i = code.indexOf(name); assert.ok(i >= 0, name); return code.slice(i, code.indexOf(end, i)); };
  const parts = block('export const CHIBI_PARTS = {', '\n};');
  for (const [part, values] of Object.entries(LOOK_PARTS)) {
    const line = parts.split('\n').find((l) => l.trim().startsWith(`${part}:`));
    assert.ok(line, `chibi.js CHIBI_PARTS has ${part}`);
    const drawn = [...line!.matchAll(/'([^']+)'/g)].map((m) => m[1]);
    assert.deepEqual(drawn, [...values], `${part} matches`);
  }
  assert.equal(parts.split('\n').filter((l) => /^\s+[\w]+: \[/.test(l)).length, Object.keys(LOOK_PARTS).length, 'no part only the page knows');
  const colors = [...block('export const CHIBI_COLORS = [', ';').matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(colors, [...LOOK_COLORS]);
  const defaults = block('export const DEFAULT_CHIBI = {', '\n};');
  for (const [k, v] of Object.entries(DEFAULT_LOOK)) assert.ok(defaults.includes(typeof v === 'string' ? `${k}: '${v}'` : `${k}: ${v}`), `default ${k}`);
  assert.ok(existsSync(join(uiDir(), 'looks3d.js')));
  assert.ok(existsSync(join(uiDir(), 'office3d', 'models', 'chibi.glb')));
  const html = readFileSync(join(uiDir(), 'index.html'), 'utf8');
  assert.doesNotMatch(html, /<script[^>]+src="\/looks3d\.js"/);
  assert.match(html, /id="office-looks-sheet"/);
});
