import { query } from '../db.js';

/**
 * Add the studio's late fee to charges that are still due past the studio's deadline
 * (counted from when the lesson was charged). Each charge gets it at most once, using the
 * percent in effect when it applies. Only lessons of studio-managed coaches qualify.
 *
 * Run before reading or changing charges; reporting or paying first keeps a charge out of
 * `status = 'due'`, which stops the clock. Pass filters to limit the work.
 */
export async function applyLateFees({ chargeId = null, studentId = null, teacherId = null, studioId = null } = {}, run = query) {
  await run(
    `UPDATE student_charges sc
        SET late_fee_cents = ROUND(sc.amount_cents * s.late_fee_percent / 100)::int,
            late_fee_applied_at = now()
       FROM lesson_completions lc
       JOIN studios s ON s.id = lc.studio_id
       JOIN teacher_studios ts ON ts.teacher_id = lc.teacher_id AND ts.studio_id = lc.studio_id
      WHERE sc.lesson_completion_id = lc.id
        AND sc.status = 'due'
        AND sc.late_fee_applied_at IS NULL
        AND sc.amount_cents > 0
        AND s.late_fee_percent > 0
        AND ts.owner_managed = true
        AND sc.created_at + make_interval(hours => s.late_fee_after_hours) <= now()
        AND ($1::int IS NULL OR sc.id = $1)
        AND ($2::int IS NULL OR sc.student_id = $2)
        AND ($3::int IS NULL OR lc.teacher_id = $3)
        AND ($4::int IS NULL OR lc.studio_id = $4)`,
    [chargeId, studentId, teacherId, studioId],
  );
}
