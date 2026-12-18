/**
 * A small five-field cron parser (minute hour day-of-month month day-of-week), in local time.
 * Supports `*`, numbers, ranges `1-5`, steps `*\/15` and `1-30/5`, lists `1,15,30`, month and
 * weekday names (`jan`, `mon`), 7 as Sunday, and the shortcuts `@hourly @daily @weekly @monthly @yearly`.
 * Like classic cron, when both day fields are restricted a day matches either of them.
 */
export interface Cron {
  minute: Set<number>;
  hour: Set<number>;
  dom: Set<number>;
  month: Set<number>;
  dow: Set<number>;
  domAny: boolean;
  dowAny: boolean;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const SHORTCUTS: Record<string, string> = {
  '@hourly': '0 * * * *',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@weekly': '0 0 * * 0',
  '@monthly': '0 0 1 * *',
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
};

function field(text: string, min: number, max: number, what: string, names?: string[], nameBase = 0): Set<number> {
  const out = new Set<number>();
  const num = (s: string): number => {
    const i = names?.indexOf(s.toLowerCase()) ?? -1;
    if (i >= 0) return i + nameBase;
    if (!/^\d+$/.test(s)) throw new Error(`cron ${what}: "${s}" is not a number`);
    return Number(s);
  };
  for (const part of text.split(',')) {
    const m = part.match(/^([^/]+)(?:\/(\d+))?$/);
    if (!m) throw new Error(`cron ${what}: cannot read "${part}"`);
    const [, range, stepText] = m;
    const step = stepText === undefined ? 1 : Number(stepText);
    if (!step) throw new Error(`cron ${what}: a step must be 1 or more`);
    let lo: number;
    let hi: number;
    if (range === '*') [lo, hi] = [min, max];
    else if (range!.includes('-')) {
      const [a, b] = range!.split('-');
      [lo, hi] = [num(a!), num(b!)];
    } else {
      lo = num(range!);
      // "5/15" means from 5 to the end, every 15.
      hi = stepText === undefined ? lo : max;
    }
    if (lo < min || hi > max || lo > hi) throw new Error(`cron ${what}: ${range} is outside ${min}-${max}`);
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

export function parseCron(expr: string): Cron {
  const text = SHORTCUTS[expr.trim().toLowerCase()] ?? expr.trim();
  const parts = text.split(/\s+/);
  if (parts.length !== 5) throw new Error(`A cron expression has 5 fields (minute hour day month weekday), not ${parts.length}: "${expr}"`);
  const [mi, h, dm, mo, dw] = parts as [string, string, string, string, string];
  const dow = field(dw, 0, 7, 'weekday', DAYS);
  if (dow.has(7)) {
    dow.delete(7);
    dow.add(0);
  }
  return {
    minute: field(mi, 0, 59, 'minute'),
    hour: field(h, 0, 23, 'hour'),
    dom: field(dm, 1, 31, 'day'),
    month: field(mo, 1, 12, 'month', MONTHS, 1),
    dow,
    // As in classic cron, a day field starting with "*" (even "*/2") does not restrict the other one.
    domAny: dm.startsWith('*'),
    dowAny: dw.startsWith('*'),
  };
}

function dayMatches(c: Cron, d: Date): boolean {
  const dom = c.dom.has(d.getDate());
  const dow = c.dow.has(d.getDay());
  // Classic cron: when either field starts with "*", both must match; when both are restricted, either may.
  return c.domAny || c.dowAny ? dom && dow : dom || dow;
}

/** The first time strictly after `from` that matches, to the minute. Undefined if none in 5 years (e.g. 31 Feb). */
export function nextRun(expr: string | Cron, from: Date | number = Date.now()): Date | undefined {
  const c = typeof expr === 'string' ? parseCron(expr) : expr;
  const d = new Date(typeof from === 'number' ? from : from.getTime());
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);
  const limit = d.getTime() + 5 * 366 * 24 * 3600_000;
  while (d.getTime() < limit) {
    if (!c.month.has(d.getMonth() + 1)) {
      d.setMonth(d.getMonth() + 1, 1);
      d.setHours(0, 0, 0, 0);
      continue;
    }
    if (!dayMatches(c, d)) {
      d.setDate(d.getDate() + 1);
      d.setHours(0, 0, 0, 0);
      continue;
    }
    if (!c.hour.has(d.getHours())) {
      d.setHours(d.getHours() + 1, 0, 0, 0);
      continue;
    }
    if (!c.minute.has(d.getMinutes())) {
      d.setMinutes(d.getMinutes() + 1, 0, 0);
      continue;
    }
    return d;
  }
  return undefined;
}
