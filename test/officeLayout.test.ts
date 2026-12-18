import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp, uiDir } from '../src/daemon/app.js';
import { createHandler } from '../src/daemon/server.js';
import { layoutFile, loadLayout, parseLayout, parsePieces, saveLayout } from '../src/core/officeLayout.js';

function repo(): string {
  const r = mkdtempSync(join(tmpdir(), 'kz-layout-'));
  execFileSync('git', ['init', '-q'], { cwd: r });
  writeFileSync(join(r, 'package.json'), JSON.stringify({ name: 'l', scripts: { test: 'node -e 0' } }));
  return r;
}

test('office layout: pieces are named, placed within the room, turned in quarters, maybe hidden', () => {
  assert.deepEqual(parsePieces({ 'desk-1': { x: 1.234, z: -2, turn: 1 }, plant: { x: 0, z: 0, turn: 0, hidden: true } }),
    { 'desk-1': { x: 1.23, z: -2, turn: 1 }, plant: { x: 0, z: 0, turn: 0, hidden: true } });
  assert.deepEqual(parsePieces({ a: { x: 0, z: 0, hidden: false } }), { a: { x: 0, z: 0, turn: 0 } });
  assert.throws(() => parsePieces({ 'Desk 1': { x: 0, z: 0 } }), /not a piece name/);
  assert.throws(() => parsePieces({ a: { x: 99, z: 0 } }), /x must be a number/);
  assert.throws(() => parsePieces({ a: { x: Number.NaN, z: 0 } }), /x must be a number/);
  assert.throws(() => parsePieces({ a: { x: 0, z: '1' } }), /z must be a number/);
  assert.throws(() => parsePieces({ a: { x: 0, z: 0, turn: 4 } }), /quarter turns/);
  assert.throws(() => parsePieces({ a: { x: 0, z: 0, turn: 0.5 } }), /quarter turns/);
  assert.throws(() => parsePieces({ a: { x: 0, z: 0, hidden: 'yes' } }), /hidden is true or false/);
  assert.throws(() => parsePieces([]), /object/);
  assert.throws(() => parsePieces(Object.fromEntries(Array.from({ length: 121 }, (_, i) => [`p${i}`, { x: 0, z: 0 }]))), /At most 120/);
  assert.throws(() => parseLayout({ huge: {} }), /Room size must be one of/);
});

test('office layout: saved per project and per room size, null resets a size, a broken file is the default room', async () => {
  const r = repo();
  assert.deepEqual(loadLayout(r), {});
  await saveLayout(r, 'medium', { 'desk-1': { x: 2, z: 3, turn: 2 } });
  await saveLayout(r, 'small', { plant: { x: 1, z: 1, turn: 0, hidden: true } });
  assert.deepEqual(loadLayout(r), { medium: { 'desk-1': { x: 2, z: 3, turn: 2 } }, small: { plant: { x: 1, z: 1, turn: 0, hidden: true } } });
  assert.ok(existsSync(join(r, '.kaizen', 'office-layout.json')));
  await saveLayout(r, 'medium', null);
  assert.deepEqual(Object.keys(loadLayout(r)), ['small']);
  await assert.rejects(saveLayout(r, 'huge', {}), /Room size/);
  writeFileSync(layoutFile(r), '{ broken');
  assert.deepEqual(loadLayout(r), {});
});

test('office layout: /api/office/layout serves, saves and refuses bad input, behind the token', async () => {
  const r = repo();
  const handler = createApp(r, 'tok', (x) => createHandler(x, 'tok'));
  const server = createServer((q, s) => void handler(q, s));
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const call = (body?: unknown) => fetch(`${base}/api/office/layout`, body === undefined
    ? { headers: { authorization: 'Bearer tok' } }
    : { method: 'POST', headers: { authorization: 'Bearer tok', 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    assert.deepEqual((await (await call()).json()).layout, {});
    const saved = await (await call({ size: 'medium', pieces: { 'kai-desk': { x: 3, z: -1, turn: 1 } } })).json();
    assert.deepEqual(saved.layout, { medium: { 'kai-desk': { x: 3, z: -1, turn: 1 } } });
    assert.equal((await call({ size: 'medium', pieces: { bad: { x: 0, z: 0, turn: 9 } } })).status, 400);
    assert.deepEqual((await (await call({ size: 'medium', pieces: null })).json()).layout, {});
    assert.equal((await fetch(`${base}/api/office/layout`)).status, 401);
  } finally {
    server.close();
  }
});

test('office layout: the 3D office names its pieces the way the server accepts', () => {
  const code = readFileSync(join(uiDir(), 'office3d.js'), 'utf8');
  const ids = [...code.matchAll(/(?:piece|one)\([`']([^`']+)[`']/g)].map((m) => m[1]!).filter((id) => !/^(obj|gltf)$/.test(id));
  assert.ok(ids.length >= 20, `found ${ids.length} pieces`);
  for (const id of ids) assert.match(id.replace(/\$\{[^}]+\}/g, '1'), /^[a-z0-9][a-z0-9-]{0,39}$/, id);
});
