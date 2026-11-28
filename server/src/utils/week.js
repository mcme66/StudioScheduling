// Date helpers operate on `YYYY-MM-DD` strings using UTC noon to avoid
// timezone / DST edge cases. weekday: 0 = Sunday ... 6 = Saturday.

import { env } from '../env.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Studio wall-clock timezone for booking / “has this lesson started?” checks. */
export function bookingTimezone() {
  return env.teacherDailyScheduleTimezone || 'America/Denver';
}

/** Offset (ms) to add to a UTC instant to get the wall-clock numbers in `timeZone` as UTC. */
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

/**
 * UTC timestamp for wall-clock `YYYY-MM-DD` + `HH:MM` in `timeZone`
 * (defaults to the studio booking timezone).
 */
export function wallTimeToUtcMs(dateStr, timeHHMM, timeZone = bookingTimezone()) {
  const t = String(timeHHMM ?? '').slice(0, 5);
  const [Y, M, D] = String(dateStr).split('-').map(Number);
  const [h, m] = t.split(':').map(Number);
  let utcMs = Date.UTC(Y, M - 1, D, h, m, 0);
  // Correct twice so DST boundaries settle.
  for (let i = 0; i < 2; i++) {
    utcMs = Date.UTC(Y, M - 1, D, h, m, 0) - wallOffsetMs(utcMs, timeZone);
  }
  return utcMs;
}

export function parseDate(dateStr) {
  const d = new Date(`${dateStr}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) {
    throw new Error(`Invalid date: ${dateStr}`);
  }
  return d;
}

export function toISODate(date) {
  return date.toISOString().slice(0, 10);
}

export function weekdayOf(dateStr) {
  return parseDate(dateStr).getUTCDay();
}

/** Monday (as YYYY-MM-DD) of the week containing `dateStr`. */
export function getMonday(dateStr) {
  const d = parseDate(dateStr);
  const day = d.getUTCDay(); // 0=Sun..6=Sat
  const diff = day === 0 ? -6 : 1 - day;
  return toISODate(new Date(d.getTime() + diff * DAY_MS));
}

/** Concrete date (YYYY-MM-DD) for a given weekday within a Monday-anchored week. */
export function dateForWeekday(mondayStr, weekday) {
  const monday = parseDate(mondayStr);
  const offset = weekday === 0 ? 6 : weekday - 1; // Mon=0 ... Sun=6
  return toISODate(new Date(monday.getTime() + offset * DAY_MS));
}

export function addWeeks(mondayStr, weeks) {
  const monday = parseDate(mondayStr);
  return toISODate(new Date(monday.getTime() + weeks * 7 * DAY_MS));
}

/** Add (or subtract) whole days from a YYYY-MM-DD date string. */
export function addDays(dateStr, days) {
  const d = parseDate(dateStr);
  return toISODate(new Date(d.getTime() + days * DAY_MS));
}

/**
 * Last date on or before `untilDate` that falls on `weekday` (0=Sun..6=Sat).
 * Returns null if none can be found (should not happen for valid inputs).
 */
export function lastWeekdayOnOrBefore(untilDate, weekday) {
  const d = parseDate(untilDate);
  for (let i = 0; i < 7; i++) {
    const candidate = new Date(d.getTime() - i * DAY_MS);
    if (candidate.getUTCDay() === weekday) return toISODate(candidate);
  }
  return null;
}

/** Whether a lesson date falls inside a weekly slot's optional series bounds. */
export function isDateInSeries(lessonDate, seriesStartDate, seriesEndDate) {
  if (seriesStartDate && lessonDate < seriesStartDate) return false;
  if (seriesEndDate && lessonDate > seriesEndDate) return false;
  return true;
}

/**
 * Whether an approved weekly assignment covers a concrete lesson date.
 * Honors the student's start week and the slot's series bounds.
 */
export function recurringCoversDate(lessonDate, startsOn, seriesStartDate, seriesEndDate) {
  if (startsOn && lessonDate < startsOn) return false;
  return isDateInSeries(lessonDate, seriesStartDate, seriesEndDate);
}

/** Next date on or after `fromISO` that falls on `weekday` (0=Sun..6=Sat). */
export function nextWeekdayOnOrAfter(fromISO, weekday) {
  const start = parseDate(fromISO);
  const delta = (weekday - start.getUTCDay() + 7) % 7;
  return toISODate(new Date(start.getTime() + delta * DAY_MS));
}

export function todayISO(timeZone = bookingTimezone()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export function isValidDateStr(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/**
 * True when the lesson start is now or in the past (studio timezone).
 * Students may book until the start instant; at start it becomes past.
 */
export function isLessonPast(lessonDate, startTime, nowMs = Date.now()) {
  const t = typeof startTime === 'string' ? startTime.slice(0, 5) : startTime;
  return wallTimeToUtcMs(lessonDate, t) <= nowMs;
}

/** True when the lesson's end time (start + duration) is now or in the past (studio timezone). */
export function isLessonFinished(lessonDate, startTime, durationMin, nowMs = Date.now()) {
  const t = typeof startTime === 'string' ? startTime.slice(0, 5) : startTime;
  const start = wallTimeToUtcMs(lessonDate, t);
  return start + (Number(durationMin) || 0) * 60_000 <= nowMs;
}
