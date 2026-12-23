/**
 * Studio owners can add a payment partner to a lesson, either an existing student
 * or a name with no student account.
 *
 * weekly_lesson_partners overrides a weekly spot's partner: a `single_week` row covers
 * only `starts_on`; otherwise the row applies from `starts_on` until a later row.
 * A row with neither a student nor a name means "no partner".
 */

export const up = (pgm) => {
  pgm.addColumns('bookings', {
    payment_partner_name: { type: 'text' },
  });
  pgm.addColumns('lesson_completions', {
    payment_partner_name: { type: 'text' },
  });

  pgm.alterColumn('student_charges', 'student_id', { notNull: false });
  pgm.addColumns('student_charges', {
    payer_name: { type: 'text' },
  });
  pgm.addConstraint(
    'student_charges',
    'student_charges_payer_present',
    'CHECK (student_id IS NOT NULL OR payer_name IS NOT NULL)',
  );

  pgm.createTable('weekly_lesson_partners', {
    id: 'id',
    recurring_assignment_id: {
      type: 'integer',
      notNull: true,
      references: 'recurring_assignments',
      onDelete: 'CASCADE',
    },
    starts_on: { type: 'date', notNull: true },
    single_week: { type: 'boolean', notNull: true, default: false },
    partner_student_id: { type: 'integer', references: 'students', onDelete: 'SET NULL' },
    partner_name: { type: 'text' },
    created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
  });
  pgm.addConstraint('weekly_lesson_partners', 'weekly_lesson_partners_unique', {
    unique: ['recurring_assignment_id', 'starts_on', 'single_week'],
  });

  pgm.sql(`
    CREATE FUNCTION weekly_partner_on(
      p_assignment_id integer,
      p_lesson_date date,
      OUT has_override boolean,
      OUT partner_student_id integer,
      OUT partner_name text
    )
    LANGUAGE sql STABLE
    AS $$
      SELECT true, w.partner_student_id, w.partner_name
        FROM weekly_lesson_partners w
       WHERE w.recurring_assignment_id = p_assignment_id
         AND w.starts_on <= p_lesson_date
         AND (NOT w.single_week OR w.starts_on = p_lesson_date)
       ORDER BY w.single_week DESC, w.starts_on DESC, w.id DESC
       LIMIT 1
    $$
  `);
};

export const down = (pgm) => {
  pgm.sql('DROP FUNCTION IF EXISTS weekly_partner_on(integer, date)');
  pgm.dropTable('weekly_lesson_partners');
  pgm.sql('DELETE FROM student_charges WHERE student_id IS NULL');
  pgm.dropConstraint('student_charges', 'student_charges_payer_present');
  pgm.dropColumns('student_charges', ['payer_name']);
  pgm.alterColumn('student_charges', 'student_id', { notNull: true });
  pgm.dropColumns('lesson_completions', ['payment_partner_name']);
  pgm.dropColumns('bookings', ['payment_partner_name']);
};
