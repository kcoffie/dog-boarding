-- Check for migration 035 (#387). Run it in the Supabase SQL editor right AFTER the migration and BEFORE
-- merging the code, as one run: case 1 ("every existing row is current") holds only until real marks exist.
-- It uses synthetic visits on 2099 dates (IDs starting "CHK035"), so it touches no real row.
--
-- It ALWAYS ends in an error, on purpose: the error rolls everything back (nothing is left behind)
-- and its message is the result, since the editor shows only the last statement. Expect:
--   ERROR: check 035: ALL PASS (rolled back)
-- followed by one line per case. "SOME FAILED" means stop: don't merge. There is no BEGIN: the
-- editor runs the script as one implicit transaction, which an error rolls back whole.
--
-- @requirements REQ-613

CREATE TEMP TABLE check_035 (n serial, name text, outcome text) ON COMMIT DROP;

CREATE FUNCTION pg_temp.check_035_row(visit text, series text, day date, cat text)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('external_id', visit, 'series_id', series, 'appointment_date', day,
    'service_category', cat, 'pet_names', jsonb_build_array('Synthetic'),
    'pet_ids', jsonb_build_array(1, 2));
$$;

-- (A parameter named like a column, e.g. id, would be read as the column.)
CREATE FUNCTION pg_temp.check_035_gone(visit text, day date) RETURNS boolean LANGUAGE sql AS $$
  SELECT t.gone_at IS NOT NULL FROM daytime_appointments t WHERE t.external_id = visit AND t.appointment_date = day;
$$;

CREATE FUNCTION pg_temp.check_035_seed() RETURNS void LANGUAGE sql AS $$
  DELETE FROM daytime_appointments WHERE external_id LIKE 'CHK035%';
  INSERT INTO daytime_appointments (external_id, series_id, appointment_date, service_category, pet_names, synced_at, seen_at) VALUES
    ('CHK035A1', 'CHK035-SA', '2099-01-05', 'DC', '{Synthetic}', '2099-01-05 08:00Z', '2099-01-05 08:00Z'),
    ('CHK035B1', 'CHK035-SB', '2099-01-05', 'DC', '{Synthetic}', '2099-01-05 08:00Z', '2099-01-05 08:00Z'),
    ('CHK035C1', 'CHK035-SC', '2099-01-05', 'PG', '{Synthetic}', '2099-01-05 08:00Z', '2099-01-05 08:00Z'),
    ('CHK035D1', 'CHK035-SD', '2099-01-05', 'PG', '{Synthetic}', '2099-01-05 08:00Z', '2099-01-05 08:00Z'),
    ('CHK035K1', 'CHK035-SK', '2099-01-05', 'Boarding', '{Synthetic}', '2099-01-05 08:00Z', '2099-01-05 08:00Z'),
    ('CHK035E1', 'CHK035-SE', '2099-01-06', 'DC', '{Synthetic}', '2099-01-05 08:00Z', '2099-01-05 08:00Z');
$$;

CREATE FUNCTION pg_temp.check_035_ok(name text, passed boolean) RETURNS void LANGUAGE sql AS $$
  INSERT INTO check_035 (name, outcome) VALUES (name, CASE WHEN passed THEN 'PASS' ELSE 'FAIL' END);
$$;

DO $$
DECLARE
  r jsonb;
  d date := '2099-01-05';
BEGIN
  -- Columns and the existing rows
  PERFORM pg_temp.check_035_ok('every existing row has seen_at and is current',
    NOT EXISTS (SELECT 1 FROM daytime_appointments WHERE external_id NOT LIKE 'CHK035%' AND (seen_at IS NULL OR gone_at IS NOT NULL)));

  -- A page that shows A1, C1 and B2 (B1's check-in) for 2099-01-05
  PERFORM pg_temp.check_035_seed();
  r := sync_daytime_page(jsonb_build_array(
         pg_temp.check_035_row('CHK035A1', 'CHK035-SA', d, 'DC'),
         pg_temp.check_035_row('CHK035B2', 'CHK035-SB', d, 'DC'),
         pg_temp.check_035_row('CHK035C1', 'CHK035-SC', d, 'PG')),
       ARRAY[d], '2099-01-05 10:00Z');
  PERFORM pg_temp.check_035_ok('a removed visit is marked gone', pg_temp.check_035_gone('CHK035D1', d));
  PERFORM pg_temp.check_035_ok('a check-in leftover is marked gone', pg_temp.check_035_gone('CHK035B1', d));
  PERFORM pg_temp.check_035_ok('the new check-in ID is current', NOT pg_temp.check_035_gone('CHK035B2', d));
  PERFORM pg_temp.check_035_ok('visits the page showed stay current',
    NOT pg_temp.check_035_gone('CHK035A1', d) AND NOT pg_temp.check_035_gone('CHK035C1', d));
  PERFORM pg_temp.check_035_ok('a Boarding row is never marked', NOT pg_temp.check_035_gone('CHK035K1', d));
  PERFORM pg_temp.check_035_ok('a date the page did not judge is untouched', NOT pg_temp.check_035_gone('CHK035E1', '2099-01-06'));
  PERFORM pg_temp.check_035_ok('it returns 3 saved, 2 marked, none held',
    (r ->> 'upserted')::int = 3 AND (r ->> 'marked')::int = 2 AND jsonb_array_length(r -> 'held') = 0);

  -- Seen again: current again
  r := sync_daytime_page(jsonb_build_array(pg_temp.check_035_row('CHK035D1', 'CHK035-SD', d, 'PG')), '{}', '2099-01-05 11:00Z');
  PERFORM pg_temp.check_035_ok('a visit seen again is current again', NOT pg_temp.check_035_gone('CHK035D1', d));

  -- An older read finishing last
  r := sync_daytime_page(jsonb_build_array(pg_temp.check_035_row('CHK035B1', 'CHK035-SB', d, 'DC')), ARRAY[d], '2099-01-05 09:30Z');
  PERFORM pg_temp.check_035_ok('an older read does not bring back a visit a newer read marked gone', pg_temp.check_035_gone('CHK035B1', d));
  PERFORM pg_temp.check_035_ok('an older read does not mark visits a newer read saw',
    NOT pg_temp.check_035_gone('CHK035A1', d) AND NOT pg_temp.check_035_gone('CHK035B2', d)
    AND NOT pg_temp.check_035_gone('CHK035C1', d) AND NOT pg_temp.check_035_gone('CHK035D1', d));

  -- The series stop
  PERFORM pg_temp.check_035_seed();
  r := sync_daytime_page(jsonb_build_array(pg_temp.check_035_row('CHK035A1', 'CHK035-SA', d, 'DC')), ARRAY[d], '2099-01-05 12:00Z');
  PERFORM pg_temp.check_035_ok('a page losing 3 of 4 series holds the date and marks nothing',
    r -> 'held' = jsonb_build_array(d) AND (r ->> 'marked')::int = 0);
  PERFORM pg_temp.check_035_seed();
  r := sync_daytime_page(jsonb_build_array(
         pg_temp.check_035_row('CHK035A2', 'CHK035-SA', d, 'DC'), pg_temp.check_035_row('CHK035B2', 'CHK035-SB', d, 'DC'),
         pg_temp.check_035_row('CHK035C2', 'CHK035-SC', d, 'PG'), pg_temp.check_035_row('CHK035D2', 'CHK035-SD', d, 'PG')),
       ARRAY[d], '2099-01-05 12:00Z');
  PERFORM pg_temp.check_035_ok('check-ins alone never hold a date (4 leftovers marked)',
    jsonb_array_length(r -> 'held') = 0 AND (r ->> 'marked')::int = 4);

  -- Privileges
  PERFORM pg_temp.check_035_ok('only the service role may run the function',
    NOT has_function_privilege('anon', 'sync_daytime_page(jsonb,date[],timestamptz)', 'execute')
    AND NOT has_function_privilege('authenticated', 'sync_daytime_page(jsonb,date[],timestamptz)', 'execute')
    AND has_function_privilege('service_role', 'sync_daytime_page(jsonb,date[],timestamptz)', 'execute'));
END;
$$;

-- The result, as an error, so it shows in the editor and rolls everything back.
DO $$
DECLARE
  failed integer;
  report text;
BEGIN
  SELECT count(*) FILTER (WHERE outcome <> 'PASS'),
         string_agg(n || '. ' || name || ': ' || outcome, E'\n' ORDER BY n)
  INTO failed, report FROM check_035;
  RAISE EXCEPTION E'check 035: % (rolled back)\n%',
    CASE WHEN failed = 0 THEN 'ALL PASS' ELSE 'SOME FAILED (' || failed || ')' END, report;
END;
$$;
