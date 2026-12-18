import assert from 'node:assert/strict';
import { test } from 'node:test';
import { main } from './cli.js';
const fs = { 'a.txt': 'x\ny', 'b.txt': 'z' };
test('json flag', () => {
  assert.equal(main(['a.txt', 'b.txt'], fs), '2 files, 3 lines, largest a.txt');
  assert.deepEqual(JSON.parse(main(['--json', 'a.txt', 'b.txt'], fs)), { files: 2, lines: 3, largest: 'a.txt' });
});
