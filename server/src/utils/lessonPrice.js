import { withTransaction } from '../db.js';
import { addDays, isLessonPast, todayISO } from './week.js';

const fmtDate = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : d);

/**
 * Apply a coach's new default price to lessons that haven't started yet.
 * Weekly lesson times change from the next occurrence on, even when a student
 * holds the spot; earlier weeks keep their old price via slot_price_history.
 * Past one-time lessons are left alone.
 */
export async function applyDefaultPriceToLessons(teacherId, priceCents) {
  const today = todayISO();
  await withTransaction(async (client) => {
    const { rows: slots } = await client.query(
      `SELECT id, start_time, price_cents, one_off_date, series_start_date, series_end_date
         FROM slots
        WHERE teacher_id = $1 AND price_cents <> $2
        FOR UPDATE`,
      [teacherId, priceCents],
    );

    for (const slot of slots) {
      // First lesson date that gets the new price: today unless today's lesson has started.
      const cutoff = isLessonPast(today, slot.start_time) ? addDays(today, 1) : today;

      if (slot.one_off_date) {
        if (fmtDate(slot.one_off_date) < cutoff) continue;
      } else {
        const seriesStart = slot.series_start_date ? fmtDate(slot.series_start_date) : null;
        const seriesEnd = slot.series_end_date ? fmtDate(slot.series_end_date) : null;
        if (seriesEnd && seriesEnd < cutoff) continue;
        if (!seriesStart || seriesStart < cutoff) {
          await client.query(
            `INSERT INTO slot_price_history (slot_id, valid_until, price_cents)
             VALUES ($1, $2, $3)
             ON CONFLICT (slot_id, valid_until) DO NOTHING`,
            [slot.id, cutoff, slot.price_cents],
          );
        }
      }

      await client.query('UPDATE slots SET price_cents = $1 WHERE id = $2', [priceCents, slot.id]);
    }

    await client.query(
      `UPDATE cancellation_requests SET price_cents = $1
        WHERE teacher_id = $2 AND status = 'pending' AND price_cents <> $1
          AND (lesson_date IS NULL OR lesson_date >= $3)`,
      [priceCents, teacherId, today],
    );
  });
}
