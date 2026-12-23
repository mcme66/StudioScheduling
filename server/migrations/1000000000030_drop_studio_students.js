/** Studio students are gone: drop owner marks, the student's home studio, and the reduced floor fee rates. */

export const up = (pgm) => {
  pgm.dropTable('studio_student_marks');
  pgm.dropColumns('students', ['home_studio_id']);
  pgm.dropColumns('studios', ['studio_student_floor_fee_percent', 'studio_student_floor_fee_cents']);
};

export const down = (pgm) => {
  pgm.addColumns('studios', {
    studio_student_floor_fee_cents: { type: 'integer', notNull: true, default: 0 },
    studio_student_floor_fee_percent: { type: 'numeric(6, 2)', notNull: true, default: 0 },
  });
  pgm.addConstraint('studios', 'studios_studio_student_floor_fee_cents_check', {
    check: 'studio_student_floor_fee_cents >= 0',
  });
  pgm.addConstraint('studios', 'studios_studio_student_floor_fee_percent_check', {
    check: 'studio_student_floor_fee_percent >= 0 AND studio_student_floor_fee_percent <= 100',
  });
  pgm.addColumns('students', {
    home_studio_id: { type: 'integer', references: 'studios', onDelete: 'SET NULL' },
  });
  pgm.createIndex('students', 'home_studio_id');
  pgm.createTable('studio_student_marks', {
    studio_id: { type: 'integer', notNull: true, references: 'studios', onDelete: 'CASCADE' },
    student_id: { type: 'integer', notNull: true, references: 'students', onDelete: 'CASCADE' },
    created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
  });
  pgm.addConstraint('studio_student_marks', 'studio_student_marks_pkey', {
    primaryKey: ['studio_id', 'student_id'],
  });
  pgm.createIndex('studio_student_marks', 'student_id');
};
