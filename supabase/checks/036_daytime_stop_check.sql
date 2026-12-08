-- Check for migration 036 (#387). Run it in the Supabase SQL editor right AFTER the migration, as one run.
-- It uses synthetic visits on 2099 dates (IDs starting "CHK036"), so it touches no real row.
--
-- It ALWAYS ends in an error, on purpose: the error rolls everything back (nothing is left behind)
-- and its message is the result, since the editor shows only the last statement. Expect:
--   ERROR: check 036: ALL PASS (rolled back)
-- followed by one line per case. "SOME FAILED" means stop: don't merge.
--
-- The rule: a judged date is held when at least 2 of its current DC/PG series would go AND that is
-- more than half. Expected values worked out by hand from that rule.
--
-- @requirements REQ-613

CREATE TEMP TABLE check_036 (n serial, name text, outcome text) ON COMMIT DROP;

CREATE FUNCTION pg_temp.check_036_row(visit text, day date)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('external_id', visit, 'series_id', visit || '-S', 'appointment_date', day,
    'service_category', 'DC', 'pet_names', jsonb_build_array('Synthetic'));
$$;

-- A date with the given current visits (each its own series), seen before the page below
CREATE FUNCTION pg_temp.check_036_seed(day date, visits text[]) RETURNS void LANGUAGE sql AS $$
  DELETE FROM daytime_appointments WHERE external_id LIKE 'CHK036%';
  INSERT INTO daytime_appointments (external_id, series_id, appointment_date, service_category, pet_names, synced_at, seen_at)
  SELECT v, v || '-S', day, 'DC', '{Synthetic}', '2099-02-01 08:00Z', '2099-02-01 08:00Z' FROM unnest(visits) AS v;
$$;

CREATE FUNCTION pg_temp.check_036_ok(name text, passed boolean) RETURNS void LANGUAGE sql AS $$
  INSERT INTO check_036 (name, outcome) VALUES (name, CASE WHEN passed THEN 'PASS' ELSE 'FAIL' END);
$$;

DO $$
DECLARE
  r jsonb;
  d date := '2099-02-01';
BEGIN
  -- 1 current, replaced by another visit: 1 would go (under 2) → marked
  PERFORM pg_temp.check_036_seed(d, ARRAY['CHK036A']);
  r := sync_daytime_page(jsonb_build_array(pg_temp.check_036_row('CHK036N', d)), ARRAY[d], '2099-02-01 10:00Z');
  PERFORM pg_temp.check_036_ok('a day whose only visit is replaced is marked, not held',
    jsonb_array_length(r -> 'held') = 0 AND (r ->> 'marked')::int = 1);

  -- 2 current, both replaced: 2 would go, 2 of 2 → held
  PERFORM pg_temp.check_036_seed(d, ARRAY['CHK036A', 'CHK036B']);
  r := sync_daytime_page(jsonb_build_array(pg_temp.check_036_row('CHK036N', d)), ARRAY[d], '2099-02-01 10:00Z');
  PERFORM pg_temp.check_036_ok('losing 2 of 2 holds the day',
    r -> 'held' = jsonb_build_array(d) AND (r ->> 'marked')::int = 0);

  -- 2 current, 1 gone: 1 would go → marked
  PERFORM pg_temp.check_036_seed(d, ARRAY['CHK036A', 'CHK036B']);
  r := sync_daytime_page(jsonb_build_array(pg_temp.check_036_row('CHK036A', d)), ARRAY[d], '2099-02-01 10:00Z');
  PERFORM pg_temp.check_036_ok('losing 1 of 2 is marked', jsonb_array_length(r -> 'held') = 0 AND (r ->> 'marked')::int = 1);

  -- 4 current, 2 gone: 2 would go, not more than half → marked
  PERFORM pg_temp.check_036_seed(d, ARRAY['CHK036A', 'CHK036B', 'CHK036C', 'CHK036D']);
  r := sync_daytime_page(jsonb_build_array(pg_temp.check_036_row('CHK036A', d), pg_temp.check_036_row('CHK036B', d)), ARRAY[d], '2099-02-01 10:00Z');
  PERFORM pg_temp.check_036_ok('losing exactly half (2 of 4) is marked', jsonb_array_length(r -> 'held') = 0 AND (r ->> 'marked')::int = 2);

  -- 4 current, 3 gone → held
  PERFORM pg_temp.check_036_seed(d, ARRAY['CHK036A', 'CHK036B', 'CHK036C', 'CHK036D']);
  r := sync_daytime_page(jsonb_build_array(pg_temp.check_036_row('CHK036A', d)), ARRAY[d], '2099-02-01 10:00Z');
  PERFORM pg_temp.check_036_ok('losing 3 of 4 holds the day', r -> 'held' = jsonb_build_array(d) AND (r ->> 'marked')::int = 0);

  PERFORM pg_temp.check_036_ok('only the service role may run the function',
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
  INTO failed, report FROM check_036;
  RAISE EXCEPTION E'check 036: % (rolled back)\n%',
    CASE WHEN failed = 0 THEN 'ALL PASS' ELSE 'SOME FAILED (' || failed || ')' END, report;
END;
$$;
