import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CSP, createApp, uiDir } from '../src/daemon/app.js';
import { createHandler } from '../src/daemon/server.js';

test('3D office: vendored three.js and the CC0 models are served, nothing else under their folders', async () => {
  const old = process.env.KAIZEN_HOME;
  process.env.KAIZEN_HOME = mkdtempSync(join(tmpdir(), 'kz-o3home-'));
  const r = mkdtempSync(join(tmpdir(), 'kz-o3-'));
  execFileSync('git', ['init', '-q'], { cwd: r });
  writeFileSync(join(r, 'package.json'), JSON.stringify({ name: 'o3', scripts: { test: 'node -e 0' } }));
  const handler = createApp(r, 'tok', (x) => createHandler(x, 'tok'));
  const server = createServer((q, s) => void handler(q, s));
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const types: Record<string, RegExp> = {
      '/office3d.js': /javascript/, '/office3d.css': /css/, '/vendor/three/three.module.js': /javascript/, '/vendor/three/GLTFLoader.js': /javascript/,
      '/office3d/models/rig.glb': /gltf-binary/, '/office3d/furniture/desk.obj': /text\/plain/, '/office3d/furniture/desk.mtl': /text\/plain/,
      '/office3d/furniture/couch_pillows.gltf': /gltf\+json/, '/office3d/furniture/couch_pillows.bin': /octet-stream/, '/office3d/furniture/furniturebits_texture.png': /png/,
    };
    for (const [path, type] of Object.entries(types)) {
      const res = await fetch(base + path);
      assert.equal(res.status, 200, path);
      assert.match(res.headers.get('content-type') ?? '', type, path);
      await res.arrayBuffer();
    }
    // Only listed files: no traversal, no folder listings, no other extensions.
    for (const bad of ['/office3d/models/', '/office3d/../package.json', '/vendor/three/LICENSE', '/office3d/CREDITS.md', '/vendor/three/../../src/daemon/app.ts']) {
      assert.notEqual((await fetch(base + bad)).status, 200, bad);
    }
  } finally {
    server.close();
    if (old === undefined) delete process.env.KAIZEN_HOME;
    else process.env.KAIZEN_HOME = old;
  }
});

test('3D office: the content policy adds same-origin blobs (glTF textures) and nothing else', () => {
  assert.match(CSP, /img-src 'self' data: blob:;/);
  assert.match(CSP, /connect-src 'self' blob:;/);
  assert.match(CSP, /script-src 'self';/);
  assert.doesNotMatch(CSP, /https?:|unsafe-|\*/);
});

test('3D office: every model it loads is shipped, every vendored import resolves, and the art is credited', () => {
  const ui = uiDir();
  const code = readFileSync(join(ui, 'office3d.js'), 'utf8');
  for (const [, kind, name] of code.matchAll(/put\('(obj|gltf)', '([\w-]+)'/g)) {
    const files = kind === 'obj' ? [`${name}.obj`, `${name}.mtl`] : [`${name}.gltf`, `${name}.bin`];
    for (const f of files) assert.ok(existsSync(join(ui, 'office3d', 'furniture', f)), `${f} is shipped`);
  }
  for (const m of ['rig', 'knight', 'mage', 'barbarian', 'rogue_hooded']) assert.ok(existsSync(join(ui, 'office3d', 'models', `${m}.glb`)), `${m}.glb`);
  const vendor = join(ui, 'vendor', 'three');
  for (const f of readdirSync(vendor).filter((f) => f.endsWith('.js'))) {
    const src = readFileSync(join(vendor, f), 'utf8');
    for (const [, spec = ''] of src.matchAll(/(?:^|\n)\s*(?:import|export)[^'"]*?from\s+'([^']+)'/g)) {
      assert.ok(spec.startsWith('./'), `${f} imports ${spec}: no bare specifiers (no import map under our CSP)`);
      assert.ok(existsSync(join(vendor, spec)), `${f} -> ${spec}`);
    }
  }
  const credits = readFileSync(join(ui, 'office3d', 'CREDITS.md'), 'utf8');
  for (const who of ['KayKit', 'Kenney', 'CC0']) assert.ok(credits.includes(who));
});
