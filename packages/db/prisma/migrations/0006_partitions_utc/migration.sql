-- Partition bounds must not depend on the session time zone of whoever runs the upkeep: a partition cut at local
-- midnight would overlap, or leave a gap next to, one cut at UTC midnight.
CREATE OR REPLACE FUNCTION bastion_ensure_partitions(parent regclass, days_ahead integer)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  d date;
  today date := (now() AT TIME ZONE 'UTC')::date;
  part_name text;
BEGIN
  FOR d IN SELECT generate_series(today, today + days_ahead, interval '1 day')::date LOOP
    part_name := format('%s_%s', parent::text, to_char(d, 'YYYYMMDD'));
    EXECUTE format(
      'CREATE TABLE IF NOT EXISTS %I PARTITION OF %s FOR VALUES FROM (%L) TO (%L)',
      part_name, parent, d::timestamp AT TIME ZONE 'UTC', (d + 1)::timestamp AT TIME ZONE 'UTC');
  END LOOP;
END $$;
