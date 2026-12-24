const DAY = 86_400_000;
const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
// Local dates and times are handled as if they were UTC, so that adding days is plain arithmetic.
const parse = (local) => Date.parse(`${local.length === 10 ? `${local}T00:00` : local}${local.length === 16 || local.length === 10 ? ':00' : ''}Z`);
const dateOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const weekday = (day) => (((day / DAY + 3) % 7) + 7) % 7; // 0 is Monday; 1970-01-01 was a Thursday

function clock(zone) {
  const format = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
  /** How far local time is ahead of UTC at a moment. */
  const ahead = (moment) => {
    const p = Object.fromEntries(format.formatToParts(moment).map((x) => [x.type, Number(x.value)]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - moment;
  };
  /** The moment of a local time: the first when there are two; later by the jump when there is none. */
  return (local) => {
    const before = ahead(local - DAY);
    const after = ahead(local + DAY);
    const fits = [local - before, local - after].filter((m) => m + ahead(m) === local);
    return fits.length ? Math.min(...fits) : local - before;
  };
}

/** The local days on which the rule has an occurrence, in order, without an end. */
function* ruleDays({ start, every, interval = 1, weekdays }) {
  const first = Math.floor(parse(start) / DAY) * DAY;
  if (every === 'day') for (let day = first; ; day += interval * DAY) yield day;
  if (every === 'week') {
    const wanted = (weekdays ?? [WEEKDAYS[weekday(first)]]).map((d) => WEEKDAYS.indexOf(d));
    const offsets = [...new Set(wanted)].sort((a, b) => a - b);
    if (!offsets.length) return;
    for (let monday = first - weekday(first) * DAY; ; monday += 7 * interval * DAY) {
      for (const d of offsets) if (monday + d * DAY >= first) yield monday + d * DAY;
    }
  }
  const from = new Date(first);
  let empty = 0;
  for (let k = 0; empty < 60; k += interval) { // 29 February comes back within 8 years, but some days never do
    const day = Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + k, from.getUTCDate());
    if (new Date(day).getUTCDate() !== from.getUTCDate()) { empty++; continue; }
    empty = 0;
    yield day;
  }
}

/** All occurrences of an event between two moments: [{ start, end }]. */
export function occurrences(event, from, to) {
  const { minutes, zone, count = Infinity, until, skip = [], move = {} } = event;
  const [first, last] = [Date.parse(from), Date.parse(to)];
  const toMoment = clock(zone);
  const time = parse(event.start) % DAY;
  const lastDay = until === undefined ? Infinity : parse(until);
  const lasts = minutes * 60_000;
  // Local time is never more than a day from UTC: past this day only moved ones can still matter.
  const enough = Math.max(last + 2 * DAY, ...Object.keys(move).map(parse));
  const skipped = new Set(skip);
  const found = [];
  let n = 0;
  for (const day of ruleDays(event)) {
    if (n++ >= count || day > lastDay || day > enough) break;
    const date = dateOf(day);
    if (skipped.has(date)) continue;
    const local = Object.hasOwn(move, date) ? parse(move[date]) : day + time;
    if (local + lasts < first - 2 * DAY || local > last + 2 * DAY) continue; // far outside: spare the slow part
    const start = toMoment(local);
    if (start + lasts > first && start < last) found.push(start);
  }
  return found.sort((a, b) => a - b).map((start) => ({ start: new Date(start).toISOString(), end: new Date(start + lasts).toISOString() }));
}
