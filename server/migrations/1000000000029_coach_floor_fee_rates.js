/**
 * Per-coach floor fee rates at a studio. Both null = use the studio's master rates.
 * Studio-student rates are no longer used for fees.
 */

export const up = (pgm) => {
  pgm.addColumns('teacher_studios', {
    floor_fee_percent: { type: 'numeric(6, 2)' },
    floor_fee_flat_cents: { type: 'integer' },
  });
  pgm.addConstraint('teacher_studios', 'teacher_studios_floor_fee_percent_check', {
    check: 'floor_fee_percent IS NULL OR (floor_fee_percent >= 0 AND floor_fee_percent <= 100)',
  });
  pgm.addConstraint('teacher_studios', 'teacher_studios_floor_fee_flat_cents_check', {
    check: 'floor_fee_flat_cents IS NULL OR floor_fee_flat_cents >= 0',
  });
};

export const down = (pgm) => {
  pgm.dropConstraint('teacher_studios', 'teacher_studios_floor_fee_flat_cents_check');
  pgm.dropConstraint('teacher_studios', 'teacher_studios_floor_fee_percent_check');
  pgm.dropColumns('teacher_studios', ['floor_fee_percent', 'floor_fee_flat_cents']);
};
