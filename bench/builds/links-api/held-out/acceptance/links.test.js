import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = fileURLToPath(new URL('../server.js', import.meta.url));
const freePort = () => new Promise((r) => { const s = createServer().listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
async function start(file) {
  const port = await freePort();
  const child = spawn(process.execPath, [app], { env: { ...process.env, PORT: String(port), DATA_FILE: file }, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try { await fetch(base + '/links'); return { base, stop: () => new Promise((r) => { child.on('exit', r); child.kill(); }) }; } catch { await new Promise((r) => setTimeout(r, 50)); }
  }
  child.kill();
  throw new Error('server did not start');
}
const post = (base, body) => fetch(base + '/links', { method: 'POST', headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });

test('create, list newest first, redirect counts clicks, delete, persist', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'links-')), 'links.json');
  let s = await start(file);
  try {
    const a = await post(s.base, { url: 'https://example.com/a', title: 'A' });
    assert.equal(a.status, 201);
    assert.match(a.headers.get('content-type'), /application\/json/);
    const la = await a.json();
    assert.deepEqual({ ...la, id: 'x' }, { id: 'x', url: 'https://example.com/a', title: 'A', clicks: 0 });
    assert.match(la.id, /^[A-Za-z0-9]+$/);
    const lb = await (await post(s.base, { url: 'http://example.org/b' })).json();
    assert.notEqual(la.id, lb.id);
    const list = await (await fetch(s.base + '/links')).json();
    assert.deepEqual(list.map((l) => l.id), [lb.id, la.id]);
    const r = await fetch(`${s.base}/r/${la.id}`, { redirect: 'manual' });
    assert.equal(r.status, 302);
    assert.equal(r.headers.get('location'), 'https://example.com/a');
    await fetch(`${s.base}/r/${la.id}`, { redirect: 'manual' });
    assert.equal((await (await fetch(`${s.base}/links/${la.id}`)).json()).clicks, 2);
    const d = await fetch(`${s.base}/links/${lb.id}`, { method: 'DELETE' });
    assert.equal(d.status, 204);
    assert.equal(await d.text(), '');
    await s.stop();
    s = await start(file);
    const after = await (await fetch(s.base + '/links')).json();
    assert.deepEqual(after.map((l) => [l.id, l.clicks]), [[la.id, 2]], 'data survives a restart');
  } finally {
    await s.stop();
  }
});

test('validation and unknown routes', async () => {
  const s = await start(join(mkdtempSync(join(tmpdir(), 'links-')), 'links.json'));
  try {
    for (const bad of [{ url: 'ftp://x.y' }, { url: 'not a url' }, {}, { url: '/relative' }]) {
      const r = await post(s.base, bad);
      assert.equal(r.status, 400, JSON.stringify(bad));
      assert.ok((await r.json()).error);
    }
    assert.equal((await post(s.base, '{oops')).status, 400);
    for (const path of ['/links/nope', '/r/nope', '/elsewhere']) {
      const r = await fetch(s.base + path, { redirect: 'manual' });
      assert.equal(r.status, 404, path);
      assert.ok((await r.json()).error);
    }
    assert.equal((await fetch(s.base + '/links/nope', { method: 'DELETE' })).status, 404);
  } finally {
    await s.stop();
  }
});
