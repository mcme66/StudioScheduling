import { Router } from 'express';
import { z } from 'zod';
import { query, withTransaction } from '../db.js';
import { asyncHandler, HttpError } from '../middleware/error.js';
import { requireAuth } from '../middleware/auth.js';
import { isScheduleTeacher, requireScheduleTeacher } from '../middleware/scheduleTeacher.js';
import { assertCoachMayEdit, maybeRequestCancellation } from '../services/coachManagement.js';
import {
  isValidDateStr,
  todayISO,
  isLessonPast,
  weekdayOf,
  addDays,
  isDateInSeries,
  recurringCoversDate,
  nextWeekdayOnOrAfter,
  getMonday,
} from '../utils/week.js';
import { sendBookingConfirmation } from '../services/email.js';
import {
  bookingRef,
  notifyCancellationUndone,
  notifyCoachLessonBooked,
  notifyCoachStudentCancelled,
  notifyStudentsLessonCancelled,
} from '../services/notifications.js';
import { normalizeChildrenNames } from './students.js';
import { resolveBookerStudentId } from '../utils/booker.js';
import { loadSlotForUpdate, assertSlotOpenOnDate } from '../utils/assertSlotOpen.js';
import { cancelActor, undoBookingCancellation } from '../utils/lessonCancel.js';
import {
  partnerLinksFor,
  partnerCoversLesson,
  paymentPartnerPayload,
  resolvePaymentPartnerId,
} from '../utils/partners.js';

export const bookingsRouter = Router();

/** How far back a coach may record a past taught lesson. */
const RECORD_LOOKBACK_DAYS = 120;

const fmtTime = (t) => (typeof t === 'string' ? t.slice(0, 5) : t);
const fmtDate = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : d);

const timeQuarterHour = z
  .string()
  .regex(/^([01]\d|2[0-3]):(00|15|30|45)$/, 'Times must be in 15-minute steps.');

const createSchema = z.object({
  slotId: z.number().int().positive(),
  lessonDate: z.string().refine(isValidDateStr, 'lessonDate must be YYYY-MM-DD.'),
  childName: z.string().max(120).optional().nullable(),
  paymentPartnerId: z.number().int().positive().optional().nullable(),
});

const recordSchema = z.object({
  lessonDate: z.string().refine(isValidDateStr, 'lessonDate must be YYYY-MM-DD.'),
  startTime: timeQuarterHour,
  studentId: z.number().int().positive(),
  childName: z.string().max(120).optional().nullable(),
  durationMin: z.number().int().min(15).max(180).optional(),
  priceCents: z.number().int().min(0).max(1_000_000).optional(),
});

/** Resolve which child name (if any) a parent account is booking for. */
async function resolveChildName(client, studentId, requestedChildName) {
  const { rows } = await client.query(
    'SELECT is_parent, children_names FROM students WHERE id = $1',
    [studentId],
  );
  const student = rows[0];
  if (!student) throw new HttpError(401, 'Account no longer exists.');

  if (!student.is_parent) {
    if (requestedChildName) {
      throw new HttpError(400, 'Only parent accounts can book for a child.');
    }
    return null;
  }

  const children = normalizeChildrenNames(student.children_names);
  if (!children.length) {
    throw new HttpError(
      400,
      'Add at least one child on your profile before booking as a parent.',
    );
  }
  const name = String(requestedChildName || '').trim();
  if (!name) {
    throw new HttpError(400, 'Select which child this lesson is for.');
  }
  const match = children.find((c) => c.toLowerCase() === name.toLowerCase());
  if (!match) {
    throw new HttpError(400, 'That child is not on your profile.');
  }
  return match;
}

/**
 * Coach (or owner for a managed coach): record a lesson that was already taught.
 * Creates a real booking on a one-off/weekly slot so it shows under Payments → To complete.
 */
bookingsRouter.post(
  '/record',
  requireAuth,
  requireScheduleTeacher,
  asyncHandler(async (req, res) => {
    await assertCoachMayEdit(req);
    const teacherId = req.scheduleTeacherId;
    const body = recordSchema.parse(req.body);

    if (!isLessonPast(body.lessonDate, body.startTime)) {
      throw new HttpError(400, 'That lesson has not started yet. Use Schedule for student instead.');
    }
    const earliest = addDays(todayISO(), -RECORD_LOOKBACK_DAYS);
    if (body.lessonDate < earliest) {
      throw new HttpError(400, `You can only record lessons from the last ${RECORD_LOOKBACK_DAYS} days.`);
    }

    const { rows: teacherRows } = await query(
      'SELECT email, default_price_cents, default_duration_min FROM teachers WHERE id = $1',
      [teacherId],
    );
    const teacher = teacherRows[0];
    if (!teacher) throw new HttpError(404, 'Coach not found.');

    const { rows: studentRows } = await query(
      'SELECT id, email, full_name, is_parent, children_names FROM students WHERE id = $1',
      [body.studentId],
    );
    const student = studentRows[0];
    if (!student) throw new HttpError(404, 'Student not found.');
    if (teacher.email && student.email.toLowerCase() === teacher.email.toLowerCase()) {
      throw new HttpError(400, 'You cannot record a lesson for yourself.');
    }

    const durationMin = body.durationMin ?? teacher.default_duration_min ?? 45;
    const priceCents = body.priceCents ?? teacher.default_price_cents ?? 0;
    const weekday = weekdayOf(body.lessonDate);

    const result = await withTransaction(async (client) => {
      const childName = await resolveChildName(client, student.id, body.childName);

      // Prefer an existing covering weekly/one-off slot; otherwise create a one-off.
      const { rows: oneOffRows } = await client.query(
        `SELECT * FROM slots
          WHERE teacher_id = $1 AND one_off_date = $2 AND start_time = $3::time
          FOR UPDATE`,
        [teacherId, body.lessonDate, body.startTime],
      );
      let slot = oneOffRows[0] || null;
      if (!slot) {
        const { rows: weeklies } = await client.query(
          `SELECT * FROM slots
            WHERE teacher_id = $1 AND weekday = $2 AND start_time = $3::time AND one_off_date IS NULL
            FOR UPDATE`,
          [teacherId, weekday, body.startTime],
        );
        slot =
          weeklies.find((s) =>
            isDateInSeries(
              body.lessonDate,
              s.series_start_date ? fmtDate(s.series_start_date) : null,
              s.series_end_date ? fmtDate(s.series_end_date) : null,
            ),
          ) || null;
      }
      if (!slot) {
        const inserted = await client.query(
          `INSERT INTO slots (
             teacher_id, weekday, start_time, duration_min, price_cents, one_off_date
           ) VALUES ($1, $2, $3::time, $4, $5, $6)
           RETURNING *`,
          [teacherId, weekday, body.startTime, durationMin, priceCents, body.lessonDate],
        );
        slot = inserted.rows[0];
      }

      await assertSlotOpenOnDate(client, slot, body.lessonDate, {
        bookerStudentId: student.id,
        allowPast: true,
      });

      const { rows } = await client.query(
        `INSERT INTO bookings (slot_id, student_id, lesson_date, child_name, payment_partner_id)
         VALUES ($1, $2, $3, $4, NULL) RETURNING *`,
        [slot.id, student.id, body.lessonDate, childName],
      ).catch((err) => {
        if (err?.code === '23505') {
          throw new HttpError(409, 'That time already has a lesson recorded.');
        }
        throw err;
      });

      return {
        booking: rows[0],
        slot,
        childName,
        studentName: student.full_name,
      };
    });

    res.status(201).json({
      booking: {
        id: result.booking.id,
        lessonDate: fmtDate(result.booking.lesson_date),
        startTime: fmtTime(result.slot.start_time),
        durationMin: result.slot.duration_min,
        priceCents: result.slot.price_cents,
        childName: result.childName,
        student: { id: student.id, name: result.studentName, email: student.email },
      },
    });
  }),
);

bookingsRouter.post(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    const bookerStudentId = await resolveBookerStudentId(req.user);
    const {
      slotId,
      lessonDate,
      childName: requestedChildName,
      paymentPartnerId: requestedPartnerId,
    } = createSchema.parse(req.body);

    if (lessonDate < todayISO()) {
      throw new HttpError(400, 'That date is in the past.');
    }

    const booking = await withTransaction(async (client) => {
      const childName = await resolveChildName(client, bookerStudentId, requestedChildName);
      const paymentPartnerId = await resolvePaymentPartnerId(
        bookerStudentId,
        requestedPartnerId,
        (text, params) => client.query(text, params),
        childName,
      );

      const slot = await loadSlotForUpdate(client, slotId);

      // Teachers-as-students may only book other instructors.
      if (req.user.role === 'teacher' && slot.teacher_id === req.user.id) {
        throw new HttpError(400, 'You cannot book a lesson on your own schedule.');
      }

      await assertSlotOpenOnDate(client, slot, lessonDate, { bookerStudentId });

      const { rows } = await client.query(
        `INSERT INTO bookings (slot_id, student_id, lesson_date, child_name, payment_partner_id)
         VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [slotId, bookerStudentId, lessonDate, childName, paymentPartnerId],
      ).catch((err) => {
        if (err?.code === '23505') {
          throw new HttpError(409, 'That time was just booked. Please choose another.');
        }
        throw err;
      });
      return { booking: rows[0], slot, childName, paymentPartnerId };
    });

    // Send confirmation (best-effort) after the transaction commits.
    const [{ rows: studentRows }, { rows: teacherRows }] = await Promise.all([
      query('SELECT full_name, email, receive_emails FROM students WHERE id = $1', [bookerStudentId]),
      query('SELECT full_name FROM teachers WHERE id = $1', [booking.slot.teacher_id]),
    ]);
    await sendBookingConfirmation({
      student: studentRows[0],
      teacher: teacherRows[0],
      slot: booking.slot,
      lessonDate,
      childName: booking.childName,
    });
    await notifyCoachLessonBooked({
      teacherId: booking.slot.teacher_id,
      studentId: bookerStudentId,
      childName: booking.childName,
      lessonDate,
      startTime: booking.slot.start_time,
    });

    res.status(201).json({
      booking: {
        id: booking.booking.id,
        slotId,
        lessonDate,
        status: booking.booking.status,
        childName: booking.childName,
        paymentPartnerId: booking.paymentPartnerId,
      },
    });
  }),
);

bookingsRouter.get(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    const bookerStudentId = await resolveBookerStudentId(req.user);
    const links = await partnerLinksFor(bookerStudentId);
    const visibleIds = [bookerStudentId, ...new Set(links.map((l) => l.partnerId))];

    const { rows: bookings } = await query(
      `SELECT b.id, b.lesson_date, b.status, b.cancelled_by, b.created_at, b.child_name,
              b.student_id, b.payment_partner_id,
              st.full_name AS booker_name, pp.full_name AS payment_partner_name,
              s.weekday, s.start_time, s.duration_min,
              slot_price_on(s.id, b.lesson_date, s.price_cents) AS price_cents,
              t.id AS teacher_id, t.full_name AS teacher_name
         FROM bookings b
         JOIN slots s ON s.id = b.slot_id
         JOIN teachers t ON t.id = s.teacher_id
         JOIN students st ON st.id = b.student_id
         LEFT JOIN students pp ON pp.id = b.payment_partner_id
        WHERE b.student_id = ANY($1::int[])
          AND (
            b.status = 'booked'
            OR (
              b.status = 'cancelled'
              AND b.cancelled_by IN ('student', 'teacher')
              AND b.lesson_date >= $2::date
            )
          )
          AND NOT EXISTS (
            SELECT 1 FROM recurring_assignments ra
             WHERE ra.slot_id = b.slot_id
               AND ra.student_id = b.student_id
               AND ra.status = 'pending'
               AND ra.starts_on <= b.lesson_date
          )
        ORDER BY b.lesson_date`,
      [visibleIds, todayISO()],
    );

    const recurringSql = `SELECT ra.id, ra.slot_id, ra.child_name, ra.student_id, ra.payment_partner_id, ra.starts_on,
              st.full_name AS booker_name, pp.full_name AS payment_partner_name,
              s.weekday, s.start_time, s.duration_min, s.price_cents,
              s.series_start_date, s.series_end_date,
              t.id AS teacher_id, t.full_name AS teacher_name
         FROM recurring_assignments ra
         JOIN slots s ON s.id = ra.slot_id
         JOIN teachers t ON t.id = s.teacher_id
         JOIN students st ON st.id = ra.student_id
         LEFT JOIN students pp ON pp.id = ra.payment_partner_id
        WHERE ra.student_id = ANY($1::int[]) AND ra.status = $2
        ORDER BY s.weekday, s.start_time`;
    const [{ rows: recurring }, { rows: pendingRecurring }] = await Promise.all([
      query(recurringSql, [visibleIds, 'approved']),
      query(recurringSql, [visibleIds, 'pending']),
    ]);

    const visibleBookings = bookings.filter((b) =>
      partnerCoversLesson(links, bookerStudentId, b.student_id, b.child_name),
    );
    const visibleRecurring = recurring.filter((r) =>
      partnerCoversLesson(links, bookerStudentId, r.student_id, r.child_name),
    );
    const visiblePending = pendingRecurring.filter((r) =>
      partnerCoversLesson(links, bookerStudentId, r.student_id, r.child_name),
    );

    const today = todayISO();

    // Per-week exceptions from the start of this week, so the week calendar
    // can show earlier days of the current week correctly.
    const recurringSlotIds = visibleRecurring.map((r) => r.slot_id);
    let exceptionsBySlot = new Map();
    if (recurringSlotIds.length) {
      const { rows: excRows } = await query(
        `SELECT slot_id, exception_date, kind, cancelled_by FROM slot_exceptions
          WHERE slot_id = ANY($1::int[]) AND exception_date >= $2`,
        [recurringSlotIds, getMonday(today)],
      );
      for (const e of excRows) {
        const date = fmtDate(e.exception_date);
        if (!exceptionsBySlot.has(e.slot_id)) exceptionsBySlot.set(e.slot_id, []);
        exceptionsBySlot.get(e.slot_id).push({
          date,
          kind: e.kind,
          cancelledBy: e.cancelled_by || null,
        });
      }
    }

    const accessFor = (row) => {
      const isBooker = row.student_id === bookerStudentId;
      return {
        isPartner: !isBooker,
        partnerName: isBooker ? null : row.booker_name || null,
        paymentPartner: paymentPartnerPayload(row.payment_partner_id, row.payment_partner_name),
        canManage: isBooker,
      };
    };

    const mapped = visibleBookings.map((b) => {
      const access = accessFor(b);
      const past = fmtDate(b.lesson_date) < today;
      return {
        id: b.id,
        lessonDate: fmtDate(b.lesson_date),
        startTime: fmtTime(b.start_time),
        durationMin: b.duration_min,
        priceCents: b.price_cents,
        childName: b.child_name || null,
        teacher: { id: b.teacher_id, name: b.teacher_name },
        past,
        isPartner: access.isPartner,
        partnerName: access.partnerName,
        paymentPartner: access.paymentPartner,
        canManage: access.canManage,
        status: b.status,
        cancelledBy: b.cancelled_by || null,
        canUndo: b.status === 'cancelled' && b.cancelled_by === 'student' && access.canManage && !past,
      };
    });

    res.json({
      upcoming: mapped.filter((b) => !b.past),
      past: mapped.filter((b) => b.past && b.status === 'booked').reverse(),
      pending: visiblePending.map((r) => {
        const access = accessFor(r);
        return {
          id: r.id,
          slotId: r.slot_id,
          weekday: r.weekday,
          startTime: fmtTime(r.start_time),
          durationMin: r.duration_min,
          childName: r.child_name || null,
          startsOn: r.starts_on ? fmtDate(r.starts_on) : null,
          teacher: { id: r.teacher_id, name: r.teacher_name },
          isPartner: access.isPartner,
          partnerName: access.partnerName,
          canManage: access.canManage,
        };
      }),
      recurring: visibleRecurring.flatMap((r) => {
        const startsOn = r.starts_on ? fmtDate(r.starts_on) : null;
        const seriesStart = r.series_start_date ? fmtDate(r.series_start_date) : null;
        const seriesEnd = r.series_end_date ? fmtDate(r.series_end_date) : null;
        const from = [today, startsOn, seriesStart].filter(Boolean).reduce((a, b) => (a > b ? a : b));
        const nextOccurrence = nextWeekdayOnOrAfter(from, r.weekday);
        if (!recurringCoversDate(nextOccurrence, startsOn, seriesStart, seriesEnd)) return [];
        const access = accessFor(r);
        return [{
          id: r.id,
          slotId: r.slot_id,
          weekday: r.weekday,
          startTime: fmtTime(r.start_time),
          durationMin: r.duration_min,
          priceCents: r.price_cents,
          childName: r.child_name || null,
          startsOn,
          seriesStartDate: seriesStart,
          seriesEndDate: seriesEnd,
          teacher: { id: r.teacher_id, name: r.teacher_name },
          exceptions: exceptionsBySlot.get(r.slot_id) || [],
          isPartner: access.isPartner,
          partnerName: access.partnerName,
          paymentPartner: access.paymentPartner,
          canManage: access.canManage,
        }];
      }),
    });
  }),
);

bookingsRouter.delete(
  '/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const { rows } = await query(
      `SELECT b.*, s.teacher_id, s.start_time FROM bookings b JOIN slots s ON s.id = b.slot_id WHERE b.id = $1`,
      [id],
    );
    const booking = rows[0];
    if (!booking || booking.status !== 'booked') {
      throw new HttpError(404, 'Booking not found.');
    }

    const bookerStudentId =
      req.user.role === 'student' || req.user.role === 'teacher'
        ? await resolveBookerStudentId(req.user).catch(() => null)
        : null;
    const isOwnerStudent = bookerStudentId != null && booking.student_id === bookerStudentId;
    const isOwnerTeacher = await isScheduleTeacher(req, booking.teacher_id);
    if (!isOwnerStudent && !isOwnerTeacher) {
      throw new HttpError(403, 'You cannot cancel this booking.');
    }

    if (req.user.role === 'teacher' && booking.teacher_id === req.user.id) {
      const requested = await maybeRequestCancellation(req, {
        action: 'booking_cancel',
        slotId: booking.slot_id,
        lessonDate: fmtDate(booking.lesson_date),
        bookingId: booking.id,
      });
      if (requested) {
        res.json(requested);
        return;
      }
    }

    const actor = cancelActor(req, booking.teacher_id);
    await query(
      `UPDATE bookings
          SET status = 'cancelled', cancelled_at = now(), cancelled_by = $2
        WHERE id = $1`,
      [id, actor],
    );
    const lesson = {
      lessonDate: fmtDate(booking.lesson_date),
      startTime: booking.start_time,
    };
    if (actor === 'student') {
      await notifyCoachStudentCancelled({
        ...lesson,
        teacherId: booking.teacher_id,
        studentId: booking.student_id,
        childName: booking.child_name,
        scope: 'lesson',
        ref: bookingRef(booking.id),
      });
    } else {
      await notifyStudentsLessonCancelled({
        ...lesson,
        students: [
          { studentId: booking.student_id, childName: booking.child_name, ref: bookingRef(booking.id) },
        ],
        teacherId: booking.teacher_id,
        scope: 'lesson',
        byStudio: actor === 'studio',
      });
    }
    res.json({ ok: true });
  }),
);

bookingsRouter.post(
  '/:id/undo',
  requireAuth,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Invalid lesson.');
    const restored = await undoBookingCancellation(req, id);
    await notifyCancellationUndone(restored);
    res.json({ ok: true });
  }),
);
