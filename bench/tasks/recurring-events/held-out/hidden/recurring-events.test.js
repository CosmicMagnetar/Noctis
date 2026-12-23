import assert from 'node:assert/strict';
import { test } from 'node:test';
import { occurrences } from '../events.js';

const YEAR = ['2026-01-01T00:00:00Z', '2027-01-01T00:00:00Z'];
const starts = (event, [from, to] = YEAR) => occurrences({ minutes: 60, zone: 'UTC', ...event }, from, to).map((o) => o.start.slice(5, 16));

test('weeks: chosen days, intervals from the week of start, nothing before start', () => {
  // 2026-01-01 is a Thursday.
  assert.deepEqual(starts({ start: '2026-01-01T10:00', every: 'week', count: 3 }), ['01-01T10:00', '01-08T10:00', '01-15T10:00']);
  assert.deepEqual(starts({ start: '2026-01-01T10:00', every: 'week', weekdays: ['sun', 'mon', 'fri'], interval: 2, count: 5 }), ['01-02T10:00', '01-04T10:00', '01-12T10:00', '01-16T10:00', '01-18T10:00']);
  assert.deepEqual(starts({ start: '2026-01-04T10:00', every: 'week', weekdays: ['mon', 'sun'], interval: 2, until: '2026-01-19' }), ['01-04T10:00', '01-12T10:00', '01-18T10:00']);
});

test('days and months with an interval', () => {
  assert.deepEqual(starts({ start: '2026-02-27T23:30', every: 'day', interval: 3, count: 3 }), ['02-27T23:30', '03-02T23:30', '03-05T23:30']);
  assert.deepEqual(starts({ start: '2026-01-30T08:00', every: 'month', interval: 1, count: 3 }), ['01-30T08:00', '03-30T08:00', '04-30T08:00']);
  assert.deepEqual(starts({ start: '2025-12-31T08:00', every: 'month', interval: 2, until: '2026-12-31' }), ['08-31T08:00', '10-31T08:00', '12-31T08:00']);
  assert.deepEqual(occurrences({ start: '2024-02-29T08:00', zone: 'UTC', minutes: 1, every: 'month', interval: 12 }, '2025-01-01T00:00:00Z', '2033-01-01T00:00:00Z').map((o) => o.start.slice(0, 10)), ['2028-02-29', '2032-02-29']);
});

test('count comes before skip and move; until looks at the date by the rule', () => {
  const rule = { start: '2026-05-01T09:00', every: 'day' };
  assert.deepEqual(starts({ ...rule, count: 4, skip: ['2026-05-02'], move: { '2026-05-04': '2026-05-20T11:00' } }), ['05-01T09:00', '05-03T09:00', '05-20T11:00']);
  assert.deepEqual(starts({ ...rule, until: '2026-05-02', move: { '2026-05-01': '2026-05-09T09:00', '2026-05-03': '2026-05-08T09:00' } }), ['05-02T09:00', '05-09T09:00']);
  assert.deepEqual(starts({ ...rule, every: 'week', count: 2, skip: ['2026-05-02'], move: { '2026-05-02': '2026-06-01T09:00' } }), ['05-01T09:00', '05-08T09:00']);
});

test('until is a local date', () => {
  assert.deepEqual(starts({ start: '2026-05-01T22:00', zone: 'America/New_York', every: 'day', until: '2026-05-02' }), ['05-02T02:00', '05-03T02:00']);
  assert.deepEqual(starts({ start: '2026-05-01T05:00', zone: 'Pacific/Auckland', every: 'day', until: '2026-05-02', skip: ['2026-05-01'] }), ['05-01T17:00']);
});

test('the window: partly inside counts, touching does not, moved ones come and go', () => {
  const rule = { start: '2026-05-01T09:00', every: 'day', minutes: 120 };
  assert.deepEqual(starts(rule, ['2026-05-03T11:00:00Z', '2026-05-05T09:00:00Z']), ['05-04T09:00']);
  assert.deepEqual(starts(rule, ['2026-05-03T10:59:00Z', '2026-05-05T09:01:00Z']), ['05-03T09:00', '05-04T09:00', '05-05T09:00']);
  const moved = { ...rule, move: { '2026-09-01': '2026-05-04T07:00', '2026-05-04': '2026-09-01T07:00', '2026-05-02': '2026-05-04T06:00' } };
  assert.deepEqual(starts(moved, ['2026-05-04T00:00:00Z', '2026-05-05T00:00:00Z']), ['05-04T06:00', '05-04T07:00']);
  assert.deepEqual(starts({ ...rule, minutes: 3 * 1440, count: 1 }, ['2026-05-04T08:00:00Z', '2026-05-04T08:30:00Z']), ['05-01T09:00']);
});

test('clock changes', () => {
  const on = (zone, local, extra = {}) => occurrences({ start: local, zone, minutes: 60, every: 'day', count: 1, ...extra }, ...YEAR)[0];
  assert.equal(on('America/New_York', '2026-03-08T02:30').start, '2026-03-08T07:30:00.000Z', 'does not exist: 03:30');
  assert.equal(on('America/New_York', '2026-11-01T01:30').start, '2026-11-01T05:30:00.000Z', 'happens twice: the first');
  assert.equal(on('Australia/Lord_Howe', '2026-10-04T02:15').start, '2026-10-03T15:45:00.000Z', 'the clocks jump half an hour');
  assert.equal(on('Europe/London', '2026-10-25T01:30').start, '2026-10-25T00:30:00.000Z');
  assert.equal(on('Asia/Kathmandu', '2026-06-01T00:00').start, '2026-05-31T18:15:00.000Z');
  assert.deepEqual(on('Europe/Paris', '2026-03-29T00:30', { minutes: 180 }), { start: '2026-03-28T23:30:00.000Z', end: '2026-03-29T02:30:00.000Z' });
  assert.equal(on('America/New_York', '2026-03-01T09:00', { move: { '2026-03-01': '2026-03-08T02:30' } }).start, '2026-03-08T07:30:00.000Z');
  assert.deepEqual(starts({ start: '2026-03-07T02:30', zone: 'America/New_York', every: 'day', count: 3 }), ['03-07T07:30', '03-08T07:30', '03-09T06:30'], 'only the missing one moves');
});

test('old events are quick, and answers are whole', () => {
  const t = Date.now();
  const got = occurrences({ start: '1990-01-01T09:00', zone: 'Europe/Paris', minutes: 30, every: 'day' }, '2026-07-01T00:00:00Z', '2026-07-03T00:00:00Z');
  assert.ok(Date.now() - t < 2000, `took ${Date.now() - t} ms`);
  assert.deepEqual(got, [{ start: '2026-07-01T07:00:00.000Z', end: '2026-07-01T07:30:00.000Z' }, { start: '2026-07-02T07:00:00.000Z', end: '2026-07-02T07:30:00.000Z' }]);
  assert.deepEqual(occurrences({ start: '2026-01-01T09:00', zone: 'UTC', minutes: 30, every: 'day', count: 5 }, '2030-01-01T00:00:00Z', '2031-01-01T00:00:00Z'), []);
});
