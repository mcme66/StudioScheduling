export const WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

export function fmtTime(t) {
  if (!t) return '';
  const [h, m] = t.split(':').map(Number);
  const ampm = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 || 12;
  return m === 0 ? `${h12} ${ampm}` : `${h12}:${String(m).padStart(2, '0')} ${ampm}`;
}

export function toTwelveHour(hhmm) {
  const [h, m] = (hhmm || '16:00').split(':').map(Number);
  return {
    hour: String(h % 12 || 12),
    minute: String(m).padStart(2, '0'),
    period: h >= 12 ? 'PM' : 'AM',
  };
}

export function fromTwelveHour(hour, minute, period) {
  let h = Number(hour) % 12;
  if (period === 'PM') h += 12;
  return `${String(h).padStart(2, '0')}:${String(Number(minute)).padStart(2, '0')}`;
}

export function addMinsToTime(t, mins) {
  const [h, m] = t.split(':').map(Number);
  const total = h * 60 + m + mins;
  const nh = Math.floor(total / 60) % 24;
  const nm = total % 60;
  return `${String(nh).padStart(2, '0')}:${String(nm).padStart(2, '0')}`;
}

export function fmtTimeRange(start, durationMin) {
  return `${fmtTime(start)} – ${fmtTime(addMinsToTime(start, durationMin))}`;
}

export function fmtPrice(cents) {
  if (cents == null) return '';
  const dollars = cents / 100;
  return Number.isInteger(dollars) ? `$${dollars}` : `$${dollars.toFixed(2)}`;
}

export function fmtDate(dateStr, opts = { weekday: 'short', month: 'short', day: 'numeric' }) {
  if (!dateStr) return '';
  const d = new Date(`${dateStr}T12:00:00`);
  return d.toLocaleDateString('en-US', opts);
}

// --- Week math (mirrors the server, Monday-anchored) -----------------------

const DAY_MS = 24 * 60 * 60 * 1000;

function parse(dateStr) {
  return new Date(`${dateStr}T12:00:00Z`);
}
function iso(date) {
  return date.toISOString().slice(0, 10);
}

/** Must match server `TEACHER_DAILY_SCHEDULE_TIMEZONE` (default America/Denver). */
export const BOOKING_TIMEZONE = import.meta.env?.VITE_BOOKING_TIMEZONE || 'America/Denver';

function wallOffsetMs(utcMs, timeZone) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts = fmt.formatToParts(new Date(utcMs));
  const g = {};
  for (const p of parts) {
    if (p.type !== 'literal') g[p.type] = p.value;
  }
  const asUtc = Date.UTC(+g.year, +g.month - 1, +g.day, +g.hour, +g.minute, +g.second);
  return asUtc - utcMs;
}

/** UTC ms for wall-clock date + HH:MM in the studio booking timezone. */
export function wallTimeToUtcMs(dateStr, timeHHMM, timeZone = BOOKING_TIMEZONE) {
  const t = String(timeHHMM ?? '').slice(0, 5);
  const [Y, M, D] = String(dateStr).split('-').map(Number);
  const [h, m] = t.split(':').map(Number);
  let utcMs = Date.UTC(Y, M - 1, D, h, m, 0);
  for (let i = 0; i < 2; i++) {
    utcMs = Date.UTC(Y, M - 1, D, h, m, 0) - wallOffsetMs(utcMs, timeZone);
  }
  return utcMs;
}

export function todayISO(timeZone = BOOKING_TIMEZONE) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export function getMonday(dateStr) {
  const d = parse(dateStr);
  const day = d.getUTCDay();
  const diff = day === 0 ? -6 : 1 - day;
  return iso(new Date(d.getTime() + diff * DAY_MS));
}

export function addWeeks(mondayStr, weeks) {
  return iso(new Date(parse(mondayStr).getTime() + weeks * 7 * DAY_MS));
}

export function weekEndSunday(mondayStr) {
  return dateForWeekday(mondayStr, 0);
}

export function weekSpanLabel(mondayStr) {
  const monday = parse(mondayStr);
  const sunday = parse(weekEndSunday(mondayStr));
  const f = (d) =>
    d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  return `${f(monday)} – ${f(sunday)}`;
}

export function monthStart(dateStr) {
  const d = parse(dateStr);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-01`;
}

export function addMonths(monthStartStr, delta) {
  const d = parse(monthStartStr);
  const total = d.getUTCFullYear() * 12 + d.getUTCMonth() + delta;
  const y = Math.floor(total / 12);
  const m = total % 12;
  return `${y}-${String(m + 1).padStart(2, '0')}-01`;
}

export function monthEnd(monthStartStr) {
  const next = addMonths(monthStartStr, 1);
  return iso(new Date(parse(next).getTime() - DAY_MS));
}

export function monthLabel(monthStartStr) {
  return parse(monthStartStr).toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export function weekRangeLabel(mondayStr) {
  const monday = parse(mondayStr);
  const friday = new Date(monday.getTime() + 4 * DAY_MS);
  const f = (d) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  return `${f(monday)} – ${f(friday)}`;
}

export function dateForWeekday(mondayStr, weekday) {
  const monday = parse(mondayStr);
  const offset = weekday === 0 ? 6 : weekday - 1;
  return iso(new Date(monday.getTime() + offset * DAY_MS));
}

/**
 * The next `count` dates (YYYY-MM-DD) matching `weekday`, starting from
 * `fromISO` (today by default). Includes today if it falls on `weekday`.
 */
export function upcomingWeekdayDates(weekday, count, fromISO = todayISO()) {
  const start = parse(fromISO);
  const startDay = start.getUTCDay();
  let delta = (weekday - startDay + 7) % 7;
  const dates = [];
  for (let i = 0; i < count; i++) {
    dates.push(iso(new Date(start.getTime() + (delta + i * 7) * DAY_MS)));
  }
  return dates;
}

/** True when a lesson's start is now or in the past (studio booking timezone). */
export function isSlotPast(lessonDate, startTime, nowMs = Date.now()) {
  if (!lessonDate || !startTime) return false;
  return wallTimeToUtcMs(lessonDate, startTime) <= nowMs;
}

export function isSlotBookable(slot) {
  return slot.status === 'open' && !isSlotPast(slot.lessonDate, slot.startTime);
}

/** How many weeks past the current week students can browse and book (offset 0 is this week). */
export const MAX_WEEKS_AHEAD = 4;

/** Last bookable date (Sunday of the farthest student-visible week). */
export function maxBookableDate() {
  const monday = addWeeks(getMonday(todayISO()), MAX_WEEKS_AHEAD);
  return dateForWeekday(monday, 0);
}

/** All bookable dates from `fromISO` through max bookable date (inclusive). */
export function bookableDates(fromISO = todayISO()) {
  const out = [];
  const end = parse(maxBookableDate());
  const cur = parse(fromISO);
  while (cur.getTime() <= end.getTime()) {
    out.push(iso(cur));
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return out;
}
