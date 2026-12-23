import { query, withTransaction } from '../db.js';
import { HttpError } from '../middleware/error.js';
import { recurringCoversDate, weekdayOf } from '../utils/week.js';
import { notifyStudentsCharged } from './notifications.js';

const fmtDate = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : d ? String(d).slice(0, 10) : null);

/** Split cents between booker and partner; the booker takes the odd cent. */
function splitCents(total) {
  const partner = Math.floor(total / 2);
  return [total - partner, partner];
}

/** `{ studentId }`, `{ name }` (no student account), or null. */
export function partnerOf(lesson) {
  if (lesson.paymentPartnerId) return { studentId: lesson.paymentPartnerId, name: null };
  if (lesson.paymentPartnerName) return { studentId: null, name: lesson.paymentPartnerName };
  return null;
}

/** Who pays what for one lesson: the booker alone, or split 50/50 with the partner. */
export function lessonPayers({ studentId, partner, priceCents, floorFeeCents }) {
  if (!partner) return [{ studentId, payerName: null, amountCents: priceCents, floorFeeCents }];
  const [bookerAmount, partnerAmount] = splitCents(priceCents);
  const [bookerFee, partnerFee] = splitCents(floorFeeCents);
  return [
    { studentId, payerName: null, amountCents: bookerAmount, floorFeeCents: bookerFee },
    {
      studentId: partner.studentId,
      payerName: partner.studentId ? null : partner.name,
      amountCents: partnerAmount,
      floorFeeCents: partnerFee,
    },
  ];
}

/** `chargedAt` keeps the original charge time when re-splitting, so the late-fee clock doesn't restart. */
export async function insertCharges(client, completionId, payers, chargedAt = null) {
  for (const p of payers) {
    await client.query(
      `INSERT INTO student_charges (
         lesson_completion_id, student_id, payer_name, amount_cents, floor_fee_cents, created_at
       )
       VALUES ($1, $2, $3, $4, $5, COALESCE($6::timestamptz, now()))`,
      [completionId, p.studentId, p.payerName, p.amountCents, p.floorFeeCents, chargedAt],
    );
  }
}

async function validatePartner(partner, bookerId) {
  if (!partner) return null;
  if (partner.studentId) {
    if (partner.studentId === bookerId) {
      throw new HttpError(400, 'The partner can’t be the student who booked the lesson.');
    }
    const { rows } = await query('SELECT id FROM students WHERE id = $1', [partner.studentId]);
    if (!rows[0]) throw new HttpError(404, 'That student was not found.');
    return { studentId: partner.studentId, name: null };
  }
  const name = String(partner.name || '').trim();
  if (!name) throw new HttpError(400, 'Enter the partner’s name.');
  return { studentId: null, name };
}

/**
 * Re-split charged lessons that nobody has paid on yet, so the new partner shows up
 * on the Payments tabs right away. Lessons with a recorded payment keep their charges.
 */
async function resplitCompletions(client, completionIds, partner, { strict }) {
  const resplit = [];
  for (const id of completionIds) {
    const { rows: lcRows } = await client.query(
      `SELECT id, student_id, status, child_name, lesson_date, start_time
         FROM lesson_completions WHERE id = $1 FOR UPDATE`,
      [id],
    );
    const lc = lcRows[0];
    await client.query(
      'UPDATE lesson_completions SET payment_partner_id = $1, payment_partner_name = $2 WHERE id = $3',
      [partner?.studentId ?? null, partner && !partner.studentId ? partner.name : null, id],
    );
    if (lc.status !== 'charged') continue;
    const { rows: charges } = await client.query(
      'SELECT id, status, amount_cents, floor_fee_cents, created_at FROM student_charges WHERE lesson_completion_id = $1 FOR UPDATE',
      [id],
    );
    if (charges.some((c) => c.status !== 'due')) {
      if (strict) {
        throw new HttpError(400, 'A payment is already recorded for this lesson. Mark it unpaid first.');
      }
      continue;
    }
    const priceCents = charges.reduce((n, c) => n + c.amount_cents, 0);
    const floorFeeCents = charges.reduce((n, c) => n + c.floor_fee_cents, 0);
    const chargedAt = charges.reduce((min, c) => (!min || c.created_at < min ? c.created_at : min), null);
    await client.query('DELETE FROM student_charges WHERE lesson_completion_id = $1', [id]);
    const payers = lessonPayers({ studentId: lc.student_id, partner, priceCents, floorFeeCents });
    await insertCharges(client, id, payers, chargedAt);
    resplit.push({ lesson: lc, payers });
  }
  return resplit;
}

/**
 * Set (or clear, with partner = null) the payment partner on a lesson.
 * One-time bookings: that lesson. Weekly spots: `scope` 'lesson' is that date only;
 * 'forward' is that date and every later week of the series.
 */
export async function setLessonPartner({ teacherId, bookingId, recurringAssignmentId, date, scope, partner }) {
  const result = await withTransaction(async (client) => {
    if (bookingId) {
      const { rows } = await client.query(
        `SELECT b.id, b.student_id
           FROM bookings b JOIN slots s ON s.id = b.slot_id
          WHERE b.id = $1 AND s.teacher_id = $2
          FOR UPDATE OF b`,
        [bookingId, teacherId],
      );
      if (!rows[0]) throw new HttpError(404, 'Lesson not found.');
      const valid = await validatePartner(partner, rows[0].student_id);
      await client.query(
        'UPDATE bookings SET payment_partner_id = $1, payment_partner_name = $2 WHERE id = $3',
        [valid?.studentId ?? null, valid?.name ?? null, bookingId],
      );
      const { rows: lcRows } = await client.query(
        'SELECT id FROM lesson_completions WHERE booking_id = $1',
        [bookingId],
      );
      return resplitCompletions(client, lcRows.map((r) => r.id), valid, { strict: true });
    }

    const { rows } = await client.query(
      `SELECT ra.id, ra.student_id, ra.starts_on, s.weekday, s.series_start_date, s.series_end_date
         FROM recurring_assignments ra JOIN slots s ON s.id = ra.slot_id
        WHERE ra.id = $1 AND s.teacher_id = $2
          FOR UPDATE OF ra`,
      [recurringAssignmentId, teacherId],
    );
    const ra = rows[0];
    if (!ra) throw new HttpError(404, 'Lesson not found.');
    if (
      weekdayOf(date) !== ra.weekday ||
      !recurringCoversDate(date, fmtDate(ra.starts_on), fmtDate(ra.series_start_date), fmtDate(ra.series_end_date))
    ) {
      throw new HttpError(400, 'That date isn’t one of this weekly lesson’s weeks.');
    }
    const valid = await validatePartner(partner, ra.student_id);
    const forward = scope === 'forward';
    if (forward) {
      await client.query(
        'DELETE FROM weekly_lesson_partners WHERE recurring_assignment_id = $1 AND starts_on >= $2',
        [ra.id, date],
      );
    }
    await client.query(
      `INSERT INTO weekly_lesson_partners
         (recurring_assignment_id, starts_on, single_week, partner_student_id, partner_name)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (recurring_assignment_id, starts_on, single_week)
       DO UPDATE SET partner_student_id = EXCLUDED.partner_student_id,
                     partner_name = EXCLUDED.partner_name,
                     created_at = now()`,
      [ra.id, date, !forward, valid?.studentId ?? null, valid?.name ?? null],
    );
    const { rows: lcRows } = await client.query(
      `SELECT id FROM lesson_completions
        WHERE recurring_assignment_id = $1 AND ${forward ? 'lesson_date >= $2' : 'lesson_date = $2'}`,
      [ra.id, date],
    );
    return resplitCompletions(client, lcRows.map((r) => r.id), valid, { strict: !forward });
  });

  for (const { lesson, payers } of result) {
    await notifyStudentsCharged({
      charges: payers.slice(1),
      teacherId,
      childName: lesson.child_name,
      lessonDate: fmtDate(lesson.lesson_date),
      startTime: lesson.start_time,
    });
  }
  return { resplitCount: result.length };
}
