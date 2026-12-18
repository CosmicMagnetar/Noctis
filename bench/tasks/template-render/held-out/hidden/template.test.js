import assert from 'node:assert/strict';
import { test } from 'node:test';
import { render } from '../template.js';
test('escaping, raw, missing', () => {
  assert.equal(render('{{x}}', { x: '<b>"A&B\'</b>' }), '&lt;b&gt;&quot;A&amp;B&#39;&lt;/b&gt;');
  assert.equal(render('{{{x}}}', { x: '<b>' }), '<b>');
  assert.equal(render('[{{ a.b.c }}]', { a: {} }), '[]');
  assert.equal(render('{{n}} {{ok}} {{zero}}', { n: 3, ok: false, zero: 0 }), '3 false 0');
  assert.equal(render('{{a}}{{a}}', { a: 'x' }), 'xx');
});
