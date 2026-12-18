import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const between = (s, open, close) => { const a = s.indexOf(open); const b = s.indexOf(close, a); return a < 0 || b < 0 ? '' : s.slice(a, b); };
const section = (id) => {
  const m = html.match(new RegExp(`<section[^>]*\\bid=["']${id}["'][^>]*>([\\s\\S]*?)</section>`, 'i'));
  assert.ok(m, `a <section id="${id}">`);
  return m[1];
};
const count = (s, re) => (s.match(re) || []).length;

test('document basics', () => {
  assert.match(html, /<html[^>]*\blang=["']en["']/i);
  assert.match(html, /<meta[^>]*name=["']viewport["']/i);
  assert.match(html, /<title>[^<]*Crumb &amp; Co[^<]*<\/title>/i);
  assert.match(html, /<link[^>]*rel=["']stylesheet["'][^>]*href=["']styles\.css["']|<link[^>]*href=["']styles\.css["'][^>]*rel=["']stylesheet["']/i);
  assert.doesNotMatch(html, /\sstyle=["']/i, 'no inline styles');
  assert.doesNotMatch(html, /(src|href)=["']https?:\/\//i, 'no external requests');
  for (const img of html.match(/<img\b[^>]*>/gi) ?? []) assert.match(img, /\balt=["'][^"']+["']/i);
  assert.match(css, /@media[^{]*max-width:\s*600px/i);
  const nav = between(between(html, '<header', '</header>'), '<nav', '</nav>');
  for (const id of ['menu', 'hours', 'faq', 'order']) assert.match(nav, new RegExp(`href=["']#${id}["']`), `nav links to #${id}`);
  assert.match(between(html, '<footer', '</footer>'), /\w+/);
});

test('sections, in order, with their content', () => {
  const main = between(html, '<main', '</main>');
  const order = ['hero', 'menu', 'hours', 'faq', 'order'].map((id) => main.search(new RegExp(`id=["']${id}["']`)));
  assert.ok(order.every((i, k) => i >= 0 && (k === 0 || i > order[k - 1])), 'sections in order inside <main>');
  const hero = section('hero');
  assert.equal(count(html, /<h1\b/gi), 1);
  assert.match(hero, /<h1[^>]*>[^<]*Crumb/i);
  assert.match(hero, /<p\b/i);
  assert.match(hero, /<a[^>]*href=["']#order["']/i);
  const menu = section('menu');
  assert.match(menu, /<h2\b/i);
  const items = menu.match(/<article\b[\s\S]*?<\/article>/gi) ?? [];
  assert.equal(items.length, 3);
  for (const a of items) { assert.match(a, /<h3\b/i); assert.match(a, /<p\b/i); assert.match(a, /\$\d+\.\d{2}/); }
  const hours = section('hours');
  assert.match(hours, /<table\b/i);
  const rows = hours.match(/<tr\b[\s\S]*?<\/tr>/gi) ?? [];
  const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  assert.equal(rows.length, 7);
  rows.forEach((r, i) => assert.match(r, new RegExp(`<th[^>]*scope=["']row["'][^>]*>\\s*${days[i]}`, 'i')));
  assert.match(rows[0], /<td[^>]*>\s*Closed/i);
  const faq = section('faq');
  assert.ok(count(faq, /<details\b[\s\S]*?<summary\b/gi) >= 3);
  const order2 = section('order');
  const form = between(order2, '<form', '</form>');
  const inputs = form.match(/<input\b[^>]*>/gi) ?? [];
  for (const input of inputs) {
    const id = input.match(/\bid=["']([^"']+)["']/i)?.[1];
    assert.ok(id, `${input} has an id`);
    assert.match(form, new RegExp(`<label[^>]*for=["']${id}["']`, 'i'), `label for ${id}`);
  }
  const email = inputs.find((i) => /type=["']email["']/i.test(i));
  assert.ok(email && /\brequired\b/i.test(email), 'required email');
  assert.ok(inputs.some((i) => /type=["']date["']/i.test(i)), 'date input');
  assert.ok(inputs.filter((i) => /\brequired\b/i.test(i)).length >= 2, 'name and email required');
  assert.match(form, /<button[^>]*type=["']submit["']|<input[^>]*type=["']submit["']/i);
});
