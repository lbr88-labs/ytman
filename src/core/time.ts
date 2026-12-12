import { DAY_MS } from './settings';

const UNIT_MS: Record<string, number> = {
  minute: 60_000,
  hour: 3_600_000,
  day: DAY_MS,
  week: 7 * DAY_MS,
  month: 30 * DAY_MS,
  year: 365 * DAY_MS,
};

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

const MONTHS: Record<string, number> = {
  jan: 0,
  january: 0,
  feb: 1,
  february: 1,
  mar: 2,
  march: 2,
  apr: 3,
  april: 3,
  may: 4,
  jun: 5,
  june: 5,
  jul: 6,
  july: 6,
  aug: 7,
  august: 7,
  sep: 8,
  sept: 8,
  september: 8,
  oct: 9,
  october: 9,
  nov: 10,
  november: 10,
  dec: 11,
  december: 11,
};

const RELATIVE_TIME =
  /(?:(streamed|premiered|premieres|premiere|started|published)\s+)?(?:(an?)|(\d+))\s*(seconds?|minutes?|hours?|days?|weeks?|wks?|months?|years?|secs?|mins?|hrs?|mos?|yrs?|sec|min|hr|wk|mo|yr|[smhdwy])\s+ago\b/i;

const UNIT_NAMES: Record<string, string> = {
  s: 'second',
  sec: 'second',
  secs: 'second',
  second: 'second',
  seconds: 'second',
  m: 'minute',
  min: 'minute',
  mins: 'minute',
  minute: 'minute',
  minutes: 'minute',
  h: 'hour',
  hr: 'hour',
  hrs: 'hour',
  hour: 'hour',
  hours: 'hour',
  d: 'day',
  day: 'day',
  days: 'day',
  w: 'week',
  wk: 'week',
  wks: 'week',
  week: 'week',
  weeks: 'week',
  mo: 'month',
  mos: 'month',
  month: 'month',
  months: 'month',
  y: 'year',
  yr: 'year',
  yrs: 'year',
  year: 'year',
  years: 'year',
};

export interface RelativeTime {
  /** Phrase as it should be shown, e.g. "4 days ago" for both "4d ago" and "4 days ago". */
  display: string;
  timestamp: number;
  /** True when the source used an abbreviation such as "4d" or "1mo". */
  abbreviated: boolean;
}

function matchRelative(text: string): { amount: number; unit: string; prefix: string; abbreviated: boolean; raw: string } | null {
  if (!text) return null;
  const match = text.trim().match(RELATIVE_TIME);
  if (!match) return null;
  const amount = match[3] ? Number(match[3]) : 1;
  const token = match[4].toLowerCase();
  const unit = UNIT_NAMES[token];
  if (!unit || !Number.isFinite(amount)) return null;
  const abbreviated = !/^(seconds?|minutes?|hours?|days?|weeks?|months?|years?)$/.test(token);
  const prefix = match[1] ? `${match[1][0].toUpperCase()}${match[1].slice(1).toLowerCase()} ` : '';
  return { amount, unit, prefix, abbreviated, raw: match[0] };
}

function clean(text: string): string {
  return text.trim().replace(/^(streamed|premiered|premieres|premiere|started|published)\s+/i, '');
}

/** Pull a relative time out of a YouTube label. Months are 30 days and years are 365. */
export function parseRelativeLabel(text: string, now: number): RelativeTime | null {
  const match = matchRelative(text);
  if (!match) return null;
  const size = UNIT_MS[match.unit];
  if (!size) return null;
  const word = match.amount === 1 ? match.unit : `${match.unit}s`;
  return {
    display: `${match.prefix}${match.amount} ${word} ago`,
    timestamp: now - match.amount * size,
    abbreviated: match.abbreviated,
  };
}

/** Approximate timestamp for strings like "3 weeks ago", "4d ago", or "1mo ago". */
export function parseRelativeTime(text: string, now: number): number | null {
  return parseRelativeLabel(text, now)?.timestamp ?? null;
}

function parseWeekday(text: string, now: number): number | null {
  const index = WEEKDAYS.indexOf(text.toLowerCase());
  if (index < 0) return null;
  const date = new Date(now);
  let diff = (date.getDay() - index + 7) % 7;
  if (diff === 0) diff = 7;
  date.setDate(date.getDate() - diff);
  date.setHours(12, 0, 0, 0);
  return date.getTime();
}

function parseMonthDay(text: string, now: number): number | null {
  const match = text.match(/^([A-Za-z]+)\s+(\d{1,2})(?:,\s*(\d{4}))?$/);
  if (!match) return null;
  const month = MONTHS[match[1].toLowerCase()];
  if (month == null) return null;
  const day = Number(match[2]);
  const current = new Date(now);
  let year = match[3] ? Number(match[3]) : current.getFullYear();
  const build = (y: number) => new Date(y, month, day, 12, 0, 0, 0);
  let date = build(year);
  if (date.getMonth() !== month || date.getDate() !== day) return null;
  if (!match[3] && date.getTime() > now) {
    year -= 1;
    date = build(year);
    if (date.getMonth() !== month || date.getDate() !== day) return null;
  }
  return date.getTime();
}

/** Turn a YouTube history section title into an approximate watch time. */
export function parseHistoryHeader(label: string, now: number): number | null {
  const text = clean(label);
  if (!text) return null;
  if (/^today$/i.test(text)) return now;
  if (/^yesterday$/i.test(text)) return now - DAY_MS;
  return parseWeekday(text, now) ?? parseRelativeTime(text, now) ?? parseMonthDay(text, now);
}

export function formatIsoDate(timestamp: number): string {
  const date = new Date(timestamp);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function formatWhen(timestamp: number, now: number): string {
  const age = now - timestamp;
  if (age < 0) return formatIsoDate(timestamp);
  const days = Math.floor(age / DAY_MS);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.floor(days / 7)} weeks ago`;
  return formatIsoDate(timestamp);
}
