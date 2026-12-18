// Copy the parts of three.js the 3D office uses into ui/vendor/three/, flat, with every import
// rewritten to a relative path. The page has no bundler and its CSP forbids an inline import map,
// so bare `'three'` specifiers would not resolve. Run: npm run vendor:three
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'node_modules', 'three');
const out = join(root, 'ui', 'vendor', 'three');
const ADDONS = ['loaders/GLTFLoader.js', 'loaders/OBJLoader.js', 'loaders/MTLLoader.js', 'utils/SkeletonUtils.js', 'utils/BufferGeometryUtils.js', 'controls/OrbitControls.js'];

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const f of ['three.module.js', 'three.core.js']) copyFileSync(join(src, 'build', f), join(out, f));
for (const a of ADDONS) {
  const code = readFileSync(join(src, 'examples', 'jsm', a), 'utf8')
    .replace(/from\s+'three'/g, "from './three.module.js'")
    .replace(/from\s+'\.\.\/[a-z]+\/([A-Za-z]+\.js)'/g, "from './$1'");
  writeFileSync(join(out, a.split('/').pop()), code);
}
const { version, license } = JSON.parse(readFileSync(join(src, 'package.json'), 'utf8'));
copyFileSync(join(src, 'LICENSE'), join(out, 'LICENSE'));
writeFileSync(join(out, 'VERSION'), `three ${version} (${license}), copied by scripts/vendor-three.mjs\n`);
console.log(`three ${version} vendored to ui/vendor/three/`);
