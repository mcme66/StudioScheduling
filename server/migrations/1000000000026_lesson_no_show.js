/** Mark charged lessons as no-shows so students see the reason next to the charge. */

export const up = (pgm) => {
  pgm.addColumn('lesson_completions', {
    no_show: { type: 'boolean', notNull: true, default: false },
  });
  pgm.addConstraint(
    'lesson_completions',
    'lesson_completions_no_show_charged',
    "CHECK (NOT no_show OR status = 'charged')",
  );
};

export const down = (pgm) => {
  pgm.dropConstraint('lesson_completions', 'lesson_completions_no_show_charged');
  pgm.dropColumn('lesson_completions', 'no_show');
};
