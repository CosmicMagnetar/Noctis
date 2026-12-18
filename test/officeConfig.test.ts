import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp, uiDir } from '../src/daemon/app.js';
import { createHandler } from '../src/daemon/server.js';
import { DEFAULT_OFFICE, loadOffice, OFFICE_CHOICES, officeFile, parseOffice, saveOffice } from '../src/core/officeConfig.js';

function withHome<T>(fn: () => Promise<T>): Promise<T> {
  const old = process.env.KAIZEN_HOME;
  process.env.KAIZEN_HOME = mkdtempSync(join(tmpdir(), 'kz-office-'));
  return fn().finally(() => { if (old === undefined) delete process.env.KAIZEN_HOME; else process.env.KAIZEN_HOME = old; });
}

test('office room: theme, time and size are checked; colours are optional #rrggbb; gaps take the default', () => {
  assert.deepEqual(parseOffice({}), DEFAULT_OFFICE);
  assert.deepEqual(parseOffice({ theme: 'loft', time: 'day', size: 'large', colors: { floor: '#AABBCC', wall: '' } }),
    { theme: 'loft', time: 'day', size: 'large', colors: { floor: '#aabbcc' } });
  assert.throws(() => parseOffice({ theme: 'castle' }), /theme must be one of/);
  assert.throws(() => parseOffice({ size: 'huge' }), /size must be one of/);
  assert.throws(() => parseOffice({ time: 'noon' }), /time must be one of/);
  assert.throws(() => parseOffice({ colors: { floor: 'url(x)' } }), /floor colour/);
  assert.throws(() => parseOffice({ colors: [] }), /colors is an object/);
  assert.throws(() => parseOffice('loft'), /object/);
});

test('office room: saved to ~/.kaizen/office.json, null resets, a broken file falls back', () => withHome(async () => {
  assert.deepEqual(loadOffice(), DEFAULT_OFFICE);
  await saveOffice({ theme: 'garden', time: 'sunset', size: 'small' });
  assert.equal(loadOffice().theme, 'garden');
  assert.deepEqual(await saveOffice(null), DEFAULT_OFFICE);
  assert.ok(!existsSync(officeFile()));
  writeFileSync(officeFile(), '{ broken');
  assert.deepEqual(loadOffice(), DEFAULT_OFFICE);
}));

test('office room: /api/office serves, saves and refuses bad input, behind the token', () => withHome(async () => {
  const r = mkdtempSync(join(tmpdir(), 'kz-officerepo-'));
  execFileSync('git', ['init', '-q'], { cwd: r });
  writeFileSync(join(r, 'package.json'), JSON.stringify({ name: 'o', scripts: { test: 'node -e 0' } }));
  const handler = createApp(r, 'tok', (x) => createHandler(x, 'tok'));
  const server = createServer((q, s) => void handler(q, s));
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const call = (body?: unknown) => fetch(`${base}/api/office`, body === undefined
    ? { headers: { authorization: 'Bearer tok' } }
    : { method: 'POST', headers: { authorization: 'Bearer tok', 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const first = await (await call()).json();
    assert.deepEqual(first.office, DEFAULT_OFFICE);
    assert.deepEqual(first.choices, JSON.parse(JSON.stringify(OFFICE_CHOICES)));
    assert.equal((await (await call({ office: { theme: 'studio' } })).json()).office.theme, 'studio');
    assert.equal((await call({ office: { theme: 'nope' } })).status, 400);
    assert.deepEqual((await (await call({ office: null })).json()).office, DEFAULT_OFFICE);
    assert.equal((await fetch(`${base}/api/office`)).status, 401);
  } finally {
    server.close();
  }
}));

test('office room: every theme, time and size the server allows is one the 3D office draws', () => {
  const code = readFileSync(join(uiDir(), 'office3d.js'), 'utf8');
  const keys = (name: string) => {
    const at = code.indexOf(`const ${name} = {`);
    assert.ok(at >= 0, name);
    const block = code.slice(at, code.indexOf('\n};', at));
    return [...block.matchAll(/^\s+(\w+): \{/gm)].map((m) => m[1]);
  };
  assert.deepEqual(keys('THEMES').sort(), [...OFFICE_CHOICES.theme].sort());
  assert.deepEqual(keys('TIMES').sort(), OFFICE_CHOICES.time.filter((t) => t !== 'auto' && t !== 'appearance').sort());
  assert.match(code, /office\.time === 'appearance'.*colorScheme/, 'appearance chooses lighting from the workspace theme');
  const sizes = code.match(/const SIZES = \{([^\n]+)\};/)?.[1] ?? '';
  for (const s of OFFICE_CHOICES.size) assert.match(sizes, new RegExp(`\\b${s}:`), s);
});
