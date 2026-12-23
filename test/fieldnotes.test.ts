import assert from 'node:assert/strict';
import { delimiter } from 'node:path';
import { test } from 'node:test';
import { inFolder, type Backend } from '../src/core/chat.js';
import { verifyEnv } from '../src/core/verify.js';

test('verify puts the Node that runs Noctis first on PATH (an old nvm Node must not run the checks)', () => {
  const env = verifyEnv({ PATH: ['/old/nvm/v16/bin', '/usr/bin'].join(delimiter) }, '/opt/node22/bin/node');
  assert.equal(env.PATH!.split(delimiter)[0], '/opt/node22/bin');
});

test('the brain thinks in the repo it plans for, not the folder the server started in', async () => {
  let seen: string | undefined;
  const b: Backend = { id: 'x', label: 'x', ask: async (_p, o) => { seen = o.cwd; return ''; } };
  await inFolder(b, '/work/ether-crm').ask('hi', { system: '', tier: 'top' });
  assert.equal(seen, '/work/ether-crm');
});
