import assert from 'node:assert/strict';
import { test } from 'node:test';
import { splitArgs } from '../args.js';
test('escapes, joins, empties, errors', () => {
  assert.deepEqual(splitArgs("a'b c'd"), ['ab cd']);
  assert.deepEqual(splitArgs('say "he said \\"hi\\""'), ['say', 'he said "hi"']);
  assert.deepEqual(splitArgs('a\\ b c'), ['a b', 'c']);
  assert.deepEqual(splitArgs("x '' y"), ['x', '', 'y']);
  assert.deepEqual(splitArgs('  lots   of   space  '), ['lots', 'of', 'space']);
  assert.deepEqual(splitArgs("'it''s'"), ['its']);
  assert.deepEqual(splitArgs(''), []);
  assert.throws(() => splitArgs('echo "open'));
  assert.throws(() => splitArgs("echo 'open"));
});
