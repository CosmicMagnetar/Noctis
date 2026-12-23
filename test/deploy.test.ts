import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

/** The "Deploy on Hostinger" button hands over deploy/hostinger.yml alone: nothing else from the repo is there. */
test('the one-click Compose file stands on its own and keeps the node behind HTTPS', () => {
  const yml = readFileSync('deploy/hostinger.yml', 'utf8');
  assert.doesNotMatch(yml, /^\s*build:/m, 'no source to build from');
  assert.doesNotMatch(yml, /^\s*- ["']?\.{0,2}\//m, 'no files to mount');
  const ports = yml.match(/^ {4}ports:\n((?: {6}- .*\n)+)/m)![1]!;
  assert.doesNotMatch(ports, /4317/, 'the node itself is never public');
  const readme = readFileSync('deploy/README.md', 'utf8');
  assert.match(readme, /docker-hosting\?compose_url=https:\/\/raw\.githubusercontent\.com\/CosmicMagnetar\/Noctis\/main\/deploy\/hostinger\.yml/);
  // Nobody should pay for a server and then find there is no image to pull.
  if (/not published/.test(readme)) assert.doesNotMatch(readme.replace(/<!--[\s\S]*?-->/g, ''), /docker-hosting/, 'the button stays hidden until the image exists');
});
