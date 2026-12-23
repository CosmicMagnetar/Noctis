import assert from 'node:assert/strict';
import { test } from 'node:test';
import { occurrences } from './events.js';

const starts = (event, from, to) => occurrences({ minutes: 60, ...event }, from, to).map((o) => o.start.slice(0, 16));

test('keeps the local time when the clocks change', () => {
  assert.deepEqual(starts({ start: '2026-03-28T09:00', zone: 'Europe/Paris', every: 'day' }, '2026-03-01T00:00:00Z', '2026-03-31T00:00:00Z'), ['2026-03-28T08:00', '2026-03-29T07:00', '2026-03-30T07:00']);
});

test('passes over months without that day', () => {
  assert.deepEqual(starts({ start: '2026-01-31T12:00', zone: 'UTC', every: 'month', count: 3 }, '2026-01-01T00:00:00Z', '2027-01-01T00:00:00Z'), ['2026-01-31T12:00', '2026-03-31T12:00', '2026-05-31T12:00']);
});
