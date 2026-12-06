-- Check for migration 034 (#314). Run it in the Supabase SQL editor AFTER the migration, as one run.
-- It runs as a signed-in user with a synthetic id and email (the SQL editor is `postgres`, which
-- skips RLS), on 2099 nights.
--
-- It ALWAYS ends in an error, on purpose: the error rolls everything back (nothing is left behind)
-- and its message is the result, since the editor shows only the last statement. Expect:
--   ERROR: check 034: ALL PASS (rolled back)
-- followed by one line per case. "SOME FAILED" means stop: don't merge. There is no BEGIN: the
-- editor runs the script as one implicit transaction, which an error rolls back whole.
--
-- @requirements REQ-045

CREATE TEMP TABLE check_034 (n serial, name text, outcome text) ON COMMIT DROP;
GRANT ALL ON check_034 TO authenticated, anon;
GRANT USAGE ON SEQUENCE check_034_n_seq TO authenticated, anon;

-- Tries one payment of one night; returns 'ok' or the SQLSTATE it was refused with. A refused
-- insert rolls back to the block's start, so a night can be tried again.
CREATE FUNCTION pg_temp.check_034_pay(emp uuid, night date, amount numeric, lines jsonb, following date[])
RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO payments (employee_id, amount, nights, dates, paid_date, night_amounts, night_lines, following_day_nights)
  VALUES (emp, amount, 1, ARRAY[night], '2099-07-31',
          jsonb_build_object(to_char(night, 'YYYY-MM-DD'), amount), lines, following);
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE;
END;
$$;

SELECT set_config('request.jwt.claims',
  '{"role":"authenticated","sub":"00000000-0000-4000-8000-000000000034","email":"check@example.com"}', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  emp uuid;
  state text;
  stored jsonb;
  -- A good night: two dogs, $105 at 65% = $68.25, no credit.
  good constant jsonb := '{"percentage": 65, "dogs": [{"name": "zz-a", "rate": 55}, {"name": "zz-b", "rate": 50}],
    "gross": 105, "share": 68.25, "dayDogs": [], "dayGross": 0, "credit": 0}';
  -- With the night's key: {"2099-07-0N": good}
  keyed text;
BEGIN
  INSERT INTO employees (name, active) VALUES ('zz-check-034', true) RETURNING id INTO emp;
  INSERT INTO night_assignments (date, employee_id, worked_following_day)
  SELECT d::date, emp, CASE WHEN d::date = '2099-07-02' THEN true END
  FROM generate_series('2099-07-01'::date, '2099-07-05'::date, '1 day') AS d;

  -- 1. A payment whose lines add up saves, and keeps them as sent.
  state := pg_temp.check_034_pay(emp, '2099-07-01', 68.25, jsonb_build_object('2099-07-01', good), '{}');
  SELECT night_lines -> '2099-07-01' INTO stored FROM payments WHERE '2099-07-01' = ANY (dates) AND deleted_at IS NULL;
  INSERT INTO check_034 (name, outcome) VALUES ('1 a payment whose lines add up saves them as sent',
    CASE WHEN state = 'ok' AND stored = good THEN 'PASS' ELSE 'FAIL: ' || state END);

  -- 2. A "worked following day" night with a credit; $42.50 × 65% = $27.625 is stored as $27.63 and
  --    $12.50 × 65% = $8.125 as $8.13 (the page's rounding), $35.76 in all.
  state := pg_temp.check_034_pay(emp, '2099-07-02', 35.76, '{"2099-07-02": {"percentage": 65,
    "dogs": [{"name": "zz-a", "rate": 42.5}], "gross": 42.5, "share": 27.63,
    "dayDogs": [{"name": "zz-a", "rate": 12.5}], "dayGross": 12.5, "credit": 8.13}}', ARRAY['2099-07-02']::date[]);
  INSERT INTO check_034 (name, outcome) VALUES ('2 a night with a credit, rounded on the half cent, saves',
    CASE WHEN state = 'ok' THEN 'PASS' ELSE 'FAIL: ' || state END);

  keyed := '{"2099-07-03": ' || good::text || '}';

  -- 3. Refused (QB004): every one of these is the good night with one thing wrong.
  state := pg_temp.check_034_pay(emp, '2099-07-03', 68.25, NULL, '{}');
  INSERT INTO check_034 (name, outcome) VALUES ('3a no lines (an old Payroll tab) is refused (QB004)',
    CASE WHEN state = 'QB004' THEN 'PASS' ELSE 'FAIL: ' || state END);

  state := pg_temp.check_034_pay(emp, '2099-07-03', 68.25, jsonb_build_object('2099-07-04', good), '{}');
  INSERT INTO check_034 (name, outcome) VALUES ('3b lines for another night are refused (QB004)',
    CASE WHEN state = 'QB004' THEN 'PASS' ELSE 'FAIL: ' || state END);

  state := pg_temp.check_034_pay(emp, '2099-07-03', 68.25, jsonb_set(keyed::jsonb, '{2099-07-03,gross}', '100'), '{}');
  INSERT INTO check_034 (name, outcome) VALUES ('3c a gross that is not the sum of the rates is refused (QB004)',
    CASE WHEN state = 'QB004' THEN 'PASS' ELSE 'FAIL: ' || state END);

  state := pg_temp.check_034_pay(emp, '2099-07-03', 68.27, jsonb_set(keyed::jsonb, '{2099-07-03,share}', '68.27'), '{}');
  INSERT INTO check_034 (name, outcome) VALUES ('3d a share two cents off gross × % is refused (QB004)',
    CASE WHEN state = 'QB004' THEN 'PASS' ELSE 'FAIL: ' || state END);

  state := pg_temp.check_034_pay(emp, '2099-07-03', 81.25, jsonb_set(jsonb_set(jsonb_set(keyed::jsonb,
    '{2099-07-03,dayDogs}', '[{"name": "zz-a", "rate": 20}]'), '{2099-07-03,dayGross}', '20'), '{2099-07-03,credit}', '13'), '{}');
  INSERT INTO check_034 (name, outcome) VALUES ('3e a credit on a night without "worked following day" is refused (QB004)',
    CASE WHEN state = 'QB004' THEN 'PASS' ELSE 'FAIL: ' || state END);

  state := pg_temp.check_034_pay(emp, '2099-07-03', 70, keyed::jsonb, '{}');
  INSERT INTO check_034 (name, outcome) VALUES ('3f share + credit not equal to the amount paid is refused (QB004)',
    CASE WHEN state = 'QB004' THEN 'PASS' ELSE 'FAIL: ' || state END);

  state := pg_temp.check_034_pay(emp, '2099-07-03', 68.25, jsonb_set(keyed::jsonb, '{2099-07-03,dogs}',
    '[{"name": "zz-a", "rate": -5}, {"name": "zz-b", "rate": 110}]'), '{}');
  INSERT INTO check_034 (name, outcome) VALUES ('3g a negative rate is refused (QB004)',
    CASE WHEN state = 'QB004' THEN 'PASS' ELSE 'FAIL: ' || state END);

  -- $105 × 101% = $106.05: everything else adds up, so only the percentage is wrong.
  state := pg_temp.check_034_pay(emp, '2099-07-03', 106.05, jsonb_set(jsonb_set(keyed::jsonb,
    '{2099-07-03,percentage}', '101'), '{2099-07-03,share}', '106.05'), '{}');
  INSERT INTO check_034 (name, outcome) VALUES ('3h a percentage over 100 is refused (QB004)',
    CASE WHEN state = 'QB004' THEN 'PASS' ELSE 'FAIL: ' || state END);

  state := pg_temp.check_034_pay(emp, '2099-07-03', 68.25, jsonb_set(keyed::jsonb, '{2099-07-03,dogs}',
    '[{"name": " ", "rate": 55}, {"name": "zz-b", "rate": 50}]'), '{}');
  INSERT INTO check_034 (name, outcome) VALUES ('3i a dog with a blank name is refused (QB004)',
    CASE WHEN state = 'QB004' THEN 'PASS' ELSE 'FAIL: ' || state END);

  state := pg_temp.check_034_pay(emp, '2099-07-03', 68.25, jsonb_set(keyed::jsonb, '{2099-07-03,dogs}',
    '[{"name": "zz-a", "rate": "55"}, {"name": "zz-b", "rate": 50}]'), '{}');
  INSERT INTO check_034 (name, outcome) VALUES ('3j a rate written as text is refused (QB004)',
    CASE WHEN state = 'QB004' THEN 'PASS' ELSE 'FAIL: ' || state END);

  -- 4. The good night still saves after all of that (the refusals left nothing behind).
  state := pg_temp.check_034_pay(emp, '2099-07-03', 68.25, keyed::jsonb, '{}');
  INSERT INTO check_034 (name, outcome) VALUES ('4 the same night with correct lines saves',
    CASE WHEN state = 'ok' THEN 'PASS' ELSE 'FAIL: ' || state END);

  -- 5. Stored lines can't be changed (032's update rule, QB003).
  BEGIN
    UPDATE payments SET night_lines = '{}' WHERE '2099-07-01' = ANY (dates) AND deleted_at IS NULL;
    state := 'no error';
  EXCEPTION WHEN OTHERS THEN state := SQLSTATE;
  END;
  INSERT INTO check_034 (name, outcome) VALUES ('5 stored lines cannot be changed (QB003)',
    CASE WHEN state = 'QB003' THEN 'PASS' ELSE 'FAIL: ' || state END);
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
  INTO failed, report FROM check_034;
  RAISE EXCEPTION E'check 034: % (rolled back)\n%',
    CASE WHEN failed = 0 THEN 'ALL PASS' ELSE 'SOME FAILED (' || failed || ')' END, report;
END;
$$;
