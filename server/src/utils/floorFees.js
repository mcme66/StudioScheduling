import { query } from '../db.js';
import { HttpError } from '../middleware/error.js';
import { expectedFloorFeeCents } from './taughtLessons.js';

/** A coach has their own rates when either field is set; a blank field counts as 0. */
export function coachRatesOf(percent, flatCents) {
  if (percent == null && flatCents == null) return null;
  return { percent: Number(percent) || 0, flat: Number(flatCents) || 0 };
}

export async function loadFloorFeeRates(studioId, run = query) {
  const [{ rows }, { rows: coachRows }] = await Promise.all([
    run('SELECT floor_fee_percent, floor_fee_flat_cents FROM studios WHERE id = $1', [studioId]),
    run(
      `SELECT teacher_id, floor_fee_exempt, floor_fee_percent, floor_fee_flat_cents
         FROM teacher_studios WHERE studio_id = $1`,
      [studioId],
    ),
  ]);
  const studio = rows[0];
  if (!studio) throw new HttpError(404, 'Studio not found.');
  const coachRates = new Map();
  for (const r of coachRows) {
    const own = coachRatesOf(r.floor_fee_percent, r.floor_fee_flat_cents);
    if (own) coachRates.set(r.teacher_id, own);
  }
  return {
    percent: Number(studio.floor_fee_percent) || 0,
    flat: Number(studio.floor_fee_flat_cents) || 0,
    coachRates,
    exemptTeacherIds: new Set(coachRows.filter((r) => r.floor_fee_exempt).map((r) => r.teacher_id)),
  };
}

/** Floor fee for one lesson: the coach's own rates if set, otherwise the master rates. Exempt coaches pay none. */
export function feeForLesson(lesson, rates) {
  if (rates.exemptTeacherIds?.has(lesson.teacherId)) return 0;
  const { percent, flat } = rates.coachRates?.get(lesson.teacherId) ?? rates;
  return expectedFloorFeeCents(lesson.priceCents, percent, flat);
}
