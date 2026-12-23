import type { LimitHit } from './types.js';

export function accountUnavailable(text: string): boolean {
  return /\b(?:not logged in|please (?:run \/login|log in|sign in)|authentication required|failed to authenticate|invalid api key|oauth (?:token|session) (?:has )?expired|credit balance is too low|insufficient credits|subscription (?:has )?(?:expired|inactive|is inactive|is required)|payment required|no api key yet|answered 40[123]|authentication_error|invalid_api_key|model is not supported when using codex|free tier is not available|api error: 40[12])\b/i.test(text);
}

export function providerUnavailable(text: string): boolean {
  return accountUnavailable(text) || /\b(?:(?:api error:|answered)\s*50[234]|overloaded_error|service unavailable|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|spawn [^\n]* ENOENT|fetch failed|no connection to \w+)\b/i.test(text);
}

/**
 * Messages harnesses print when a plan's usage limit or credit runs out (not a short-lived
 * "too many requests", which a retry fixes). Collected from real Claude Code, Codex, OpenCode,
 * OpenRouter and Hermes output.
 */
const LIMIT_PATTERNS: RegExp[] = [
  /you'?ve (?:hit|reached) your (?:[\w-]+ )?(?:usage )?limit/i, // Claude Code "You've hit your limit · resets 3pm", Codex "You've hit your usage limit"
  /\busage[ _]limit[ _](?:reached|exceeded)/i, // "Claude AI usage limit reached|1795102800", apiError usage_limit_reached
  /\b(?:5-hour|five[ _]hour|weekly|seven[ _]day|session|opus|sonnet) limit (?:reached|hit)/i, // "5-hour limit reached ∙ resets 3pm", "Opus weekly limit reached"
  /\busageLimitExceeded\b/, // Codex app-server error code
  /\binsufficient_quota\b|exceeded your current quota/i, // OpenAI-compatible APIs
  /\bout of (?:credits|extra usage)\b|credit balance is too low|requires more credits/i, // Anthropic API, OpenRouter 402
  /\bfree-models-per-day\b|\binsufficient credits\b/i, // OpenRouter, through OpenCode and Hermes: daily free cap, no credits
  /quota exceeded for (?:quota )?metric[^\n]*per ?day/i, // Gemini's daily quota (per-minute ones pass with a retry)
];

/**
 * Code, diffs and summaries about rate limiting quote these strings too ("throw new Error('usage
 * limit reached')", "added handling for usage_limit_exceeded"). A line that looks like source is not
 * the agent's own limit.
 */
const CODE_LINE = /^\s*(?:[-+]\s{0,3})?(?:\/\/|#|\*|\/\*|(?:const|let|var|if|else|return|throw|case|export|function|def|raise|assert|expect)\b)|(?:=>|===|\bnew Error\(|\bexpect\(|\bassert\.|["'`]\s*[,)];?\s*$)/;

function limitLine(text: string): string | undefined {
  for (const line of text.split('\n')) {
    if (!line.trim() || CODE_LINE.test(line)) continue;
    if (LIMIT_PATTERNS.some((re) => re.test(line))) return line;
  }
  return undefined;
}

/**
 * An agent that ran out mid-task sometimes exits cleanly and only says so in its handoff ("Your usage
 * limit was reached, so I stopped partway"). The agent must say *it* stopped ("I stopped", "I hit my
 * limit"), so a summary about implementing rate limits ("the CLI stopped when the usage limit was
 * reached") does not count.
 */
const LIMIT_PHRASE = /\b(?:my|your|the|our)\s+(?:[\w-]+\s+)?(?:usage\s+)?limit\s+(?:was\s+|has\s+been\s+|is\s+|got\s+)?(?:reached|hit|exhausted|used up)\b/i;
const I_STOPPED = /\bI(?:'ve|'m| have| had| am)?\s+(?:\w+\s+){0,2}?(?:stop(?:ped|ping)?\b|paus|halt|could(?:n't| not) (?:finish|complete)|did(?:n't| not) (?:finish|get to))/i;
const I_HIT = /\bI\s+(?:hit|reached|ran (?:into|out of))\s+(?:my|the|our)\s+(?:[\w-]+\s+)?(?:usage\s+)?(?:limit|quota|credits)\b/i;

/** A clean exit whose handoff says the agent stopped at its usage limit. */
export function handoffLimit(summary: string | undefined, now = Date.now()): Omit<LimitHit, 'harness'> | undefined {
  if (!summary) return undefined;
  const lines = summary.split('\n').filter((l) => !CODE_LINE.test(l));
  const prose = lines.join('\n');
  const stopped = I_HIT.test(prose) || lines.some((l, i) => {
    const m = l.match(LIMIT_PHRASE);
    if (!m) return false;
    // "I stopped" in the same sentence or the next one.
    const after = (l.slice(m.index! + m[0].length) + ' ' + (lines[i + 1] ?? '')).slice(0, 160);
    return I_STOPPED.test(after);
  });
  if (!stopped) return undefined;
  const line = lines.find((l) => LIMIT_PHRASE.test(l) || I_HIT.test(l)) ?? summary;
  return { at: now, resetsAt: parseReset(prose, now), text: line.trim().slice(0, 200) };
}

const LEFT_HEADING = /^\s*(?:[-*]\s+)?(#+\s*|\*\*)?(left to do|still to do|not (?:yet )?(?:done|finished)(?: yet)?|remaining(?: work| tasks)?|to ?do next|what'?s left|unfinished|left)\b\s*(?:\*\*)?\s*([:—–]|\s-\s)?\s*(.*)$/i;
/** An offer, not work the task still needs: "add them if you allow test changes", "Optional: more tests". */
const OPTIONAL = /\b(?:optional(?:ly)?|nice to have|out of scope|not (?:asked for|requested|in scope)|if you (?:want|wish|like|prefer|allow|need)|you (?:may|might|could) (?:also )?(?:want|add|consider))\b/i;
const NOTHING = /^(?:[-*•]\s*|\d+[.)]\s*)?(?:none|nothing|n\/a|all done|no (?:open |remaining |known )?(?:items|work|tasks|issues|follow-?ups)|nothing (?:left|remaining))?\b\W*$|^(?:[-*•]\s*)?(?:none|nothing)\b/i;

/** "I stopped this part without finishing it": said by the agent about itself, not about the code. */
const I_STOPPED_EARLY = /\bI(?:'ve| have)? (?:had to )?stop(?:ped)?\b[^.\n]{0,40}\b(?:without|before) finishing\b/i;

/**
 * A handoff that lists work still to do ("Left to do", "Not done yet", "Remaining", kaizen-handoff's
 * "**Left** —"): the agent did not finish. "Left: nothing" or a heading with no items is a finished part.
 */
export function unfinished(summary: string | undefined): boolean {
  if (!summary) return false;
  if (/\bthe [\w-]+ is \*{0,2}not finished\*{0,2}/i.test(summary)) return true;
  if (I_STOPPED_EARLY.test(summary)) return true;
  const lines = summary.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i]!.match(LEFT_HEADING);
    if (!m) continue;
    const [, markup, word, sep] = m;
    const rest = m[4]!.replace(/^\*+\s*(?:[:—–-]\s*)?/, '').trim();
    // "Left the file as is" is a sentence, not a heading: a heading has markup, a separator, or nothing after it.
    if (!markup && !sep && (rest || word!.toLowerCase() === 'left')) continue;
    if (rest) {
      if (!NOTHING.test(rest) && !OPTIONAL.test(rest)) return true;
      continue;
    }
    // The items under the heading, up to a blank line after them or the next heading.
    let seen = false;
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j]!.trim();
      if (!l) { if (seen) break; continue; }
      if (/^(?:#+\s|\*\*[^*]+\*\*)/.test(l)) break;
      if (!NOTHING.test(l) && !OPTIONAL.test(l)) return true;
      seen = true;
    }
  }
  return false;
}

/** A limit-hit if this text says the agent ran out, with the reset time when the text gives one. */
export function detectLimit(text: string, now = Date.now()): Omit<LimitHit, 'harness'> | undefined {
  const line = text ? limitLine(text) : undefined;
  if (!line) return undefined;
  // OpenRouter's daily free cap resets at midnight UTC and the message does not say when.
  const d = new Date(now);
  const daily = /free-models-per-day/i.test(text) ? Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) : undefined;
  return { at: now, resetsAt: parseReset(text, now) ?? daily, text: line.trim().slice(0, 200) };
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

interface Parts { y: number; mo: number; d: number; h: number; mi: number }

/** The wall clock in `tz` (an IANA name) at `t`, or local time when there is no zone or it is unknown. */
function partsIn(t: number, tz: string | undefined): Parts {
  if (tz) {
    try {
      const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
      const p = Object.fromEntries(f.formatToParts(t).map((x) => [x.type, Number(x.value)]));
      return { y: p.year!, mo: p.month! - 1, d: p.day!, h: p.hour! % 24, mi: p.minute! };
    } catch {
      // not a zone this runtime knows: read it as local time
    }
  }
  const d = new Date(t);
  return { y: d.getFullYear(), mo: d.getMonth(), d: d.getDate(), h: d.getHours(), mi: d.getMinutes() };
}

/** Epoch ms of a wall-clock time in `tz` (local time without one). Day and month overflow roll over. */
export function zonedTime(p: Parts, tz?: string): number {
  if (!tz || !validZone(tz)) return new Date(p.y, p.mo, p.d, p.h, p.mi, 0, 0).getTime();
  const want = Date.UTC(p.y, p.mo, p.d, p.h, p.mi);
  let t = want;
  // Two passes settle the zone's offset, including across a daylight-saving change.
  for (let i = 0; i < 2; i++) {
    const q = partsIn(t, tz);
    t += want - Date.UTC(q.y, q.mo, q.d, q.h, q.mi);
  }
  return t;
}

function validZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * Reset time in epoch ms from what the harnesses print:
 *   Claude Code  "resets 10:30pm (Asia/Calcutta)", "resets Nov 28, 10am", "usage limit reached|<epoch s>"
 *   Codex        "try again in 4 days 1 hour 4 minutes", "try again at 3:45 PM", "try again at Sep 13th, 2025 7:29 PM",
 *                "resets_in_seconds": 1234, "resets_at": <epoch s>
 *   others       "resets at 2026-11-28T10:00:00Z", "retry in 2h 10m"
 * A clock time is read in the zone the message names, else local time; one already past means the next day.
 */
export function parseReset(text: string, now = Date.now()): number | undefined {
  const epoch = text.match(/\|(\d{10})\b/) ?? text.match(/"?resets?_?at"?\s*[:=]\s*(\d{10})\b/i);
  if (epoch) return Number(epoch[1]) * 1000;
  const secs = text.match(/"?resets?_in_seconds"?\s*[:=]\s*(\d+)/i);
  if (secs) return now + Number(secs[1]) * 1000;
  const iso = text.match(/\b(?:resets?|try again|available again|retry)\b[^\n]{0,16}?(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2}))/i);
  if (iso && !Number.isNaN(Date.parse(iso[1]!))) return Date.parse(iso[1]!);

  // Relative: only right after words about trying again, so "wrote 3 tests in 2 minutes" is not a reset.
  const rel = text.match(/\b(?:again|resets?|retry|available|wait)\b[^.\n]{0,24}?\bin\s+(?:(\d+)\s*d(?:ays?)?\b,?\s*(?:and\s+)?)?(?:(\d+)\s*h(?:ours?|rs?)?\b,?\s*(?:and\s+)?)?(?:(\d+)\s*m(?:in(?:ute)?s?)?\b)?/i);
  if (rel && (rel[1] || rel[2] || rel[3])) {
    const ms = ((Number(rel[1] ?? 0) * 24 + Number(rel[2] ?? 0)) * 60 + Number(rel[3] ?? 0)) * 60_000;
    if (ms > 0) return now + ms;
  }

  const m = text.match(/\b(?:resets?|try again|available again)\s+(?:at\s+|on\s+)?(?:(today|tomorrow)\s+(?:at\s+)?)?(?:([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s*(?:(\d{4}),?\s*)?(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*([ap])?\.?(m\b)?\.?(?:\s*\(([A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*)\))?/i);
  if (!m) return undefined;
  const [, day, mon, date, year, hh, mm, ap, apm, tz] = m;
  if (!(ap && apm) && !mm) return undefined; // a bare number is not a time
  let hour = Number(hh);
  const min = Number(mm ?? 0);
  if (hour > 23 || min > 59) return undefined;
  if (ap && apm) {
    if (hour < 1 || hour > 12) return undefined;
    hour = (hour % 12) + (ap.toLowerCase() === 'p' ? 12 : 0);
  }
  const month = mon ? MONTHS.indexOf(mon.toLowerCase()) : -1;
  if (mon && month < 0) return undefined; // "resets Mon 10am" or another word, not a month we can place
  const today = partsIn(now, tz);
  const at = (y: number, mo: number, d: number) => zonedTime({ y, mo, d, h: hour, mi: min }, tz);
  if (month >= 0) {
    const y = year ? Number(year) : today.y;
    let t = at(y, month, Number(date));
    if (!year && t <= now) t = at(y + 1, month, Number(date));
    return t;
  }
  let t = at(today.y, today.mo, today.d + (day?.toLowerCase() === 'tomorrow' ? 1 : 0));
  if (t <= now) t = at(today.y, today.mo, today.d + 1);
  return t;
}
