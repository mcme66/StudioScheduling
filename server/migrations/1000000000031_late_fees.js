/**
 * Studio late fees: a percent of what a student owes, added once a charge has gone
 * `late_fee_after_hours` without being paid or reported. Only for studio-managed coaches;
 * the fee goes to the studio and is never shown to coaches.
 */

export const up = (pgm) => {
  pgm.addColumns('studios', {
    late_fee_percent: { type: 'numeric(6, 2)', notNull: true, default: 0 },
    late_fee_after_hours: { type: 'integer', notNull: true, default: 24 },
  });
  pgm.addConstraint('studios', 'studios_late_fee_percent_check', {
    check: 'late_fee_percent >= 0 AND late_fee_percent <= 100',
  });
  pgm.addConstraint('studios', 'studios_late_fee_after_hours_check', {
    check: 'late_fee_after_hours >= 1 AND late_fee_after_hours <= 8760',
  });

  pgm.addColumns('student_charges', {
    late_fee_cents: { type: 'integer', notNull: true, default: 0 },
    late_fee_applied_at: { type: 'timestamptz' },
  });
  pgm.addConstraint('student_charges', 'student_charges_late_fee_cents_check', {
    check: 'late_fee_cents >= 0',
  });
};

export const down = (pgm) => {
  pgm.dropConstraint('student_charges', 'student_charges_late_fee_cents_check');
  pgm.dropColumns('student_charges', ['late_fee_cents', 'late_fee_applied_at']);
  pgm.dropConstraint('studios', 'studios_late_fee_after_hours_check');
  pgm.dropConstraint('studios', 'studios_late_fee_percent_check');
  pgm.dropColumns('studios', ['late_fee_percent', 'late_fee_after_hours']);
};
