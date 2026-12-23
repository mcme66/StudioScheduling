/**
 * Earlier prices of a lesson time. A row means lessons dated before `valid_until`
 * (and on or after the previous row's `valid_until`) were priced at `price_cents`;
 * lessons on or after the newest `valid_until` use slots.price_cents.
 */

export const up = (pgm) => {
  pgm.createTable('slot_price_history', {
    id: 'id',
    slot_id: {
      type: 'integer',
      notNull: true,
      references: 'slots',
      onDelete: 'CASCADE',
    },
    valid_until: { type: 'date', notNull: true },
    price_cents: { type: 'integer', notNull: true },
    created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
  });
  pgm.addConstraint('slot_price_history', 'slot_price_history_slot_until_unique', {
    unique: ['slot_id', 'valid_until'],
  });

  pgm.sql(`
    CREATE FUNCTION slot_price_on(p_slot_id integer, p_lesson_date date, p_current_cents integer)
    RETURNS integer
    LANGUAGE sql STABLE
    AS $$
      SELECT COALESCE(
        (SELECT h.price_cents
           FROM slot_price_history h
          WHERE h.slot_id = p_slot_id AND h.valid_until > p_lesson_date
          ORDER BY h.valid_until
          LIMIT 1),
        p_current_cents
      )
    $$
  `);
};

export const down = (pgm) => {
  pgm.sql('DROP FUNCTION IF EXISTS slot_price_on(integer, date, integer)');
  pgm.dropTable('slot_price_history');
};
