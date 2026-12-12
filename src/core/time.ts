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

function clean(text: string): string {
  return text.trim().replace(/^(streamed|premiered|started|published)\s+/i, '');
}

/** Approximate timestamp for strings like "3 weeks ago". Months are 30 days and years are 365. */
export function parseRelativeTime(text: string, now: number): number | null {
  if (!text) return null;
  const match = clean(text).match(/^(?:(a|an)|(\d+))\s+(minute|hour|day|week|month|year)s?\s+ago$/i);
  if (!match) return null;
  const amount = match[2] ? Number(match[2]) : 1;
  const unit = match[3].toLowerCase();
  const size = UNIT_MS[unit];
  if (!size || !Number.isFinite(amount)) return null;
  return now - amount * size;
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
