/** The studio can waive a charge's late fee; the waived amount is kept so it isn't re-applied. */

export const up = (pgm) => {
  pgm.addColumns('student_charges', {
    late_fee_waived_cents: { type: 'integer', notNull: true, default: 0 },
    late_fee_waived_at: { type: 'timestamptz' },
  });
};

export const down = (pgm) => {
  pgm.dropColumns('student_charges', ['late_fee_waived_cents', 'late_fee_waived_at']);
};
