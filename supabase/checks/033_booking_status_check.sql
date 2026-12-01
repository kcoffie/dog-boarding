-- Check for migration 033 (#399). Run it in the Supabase SQL editor right AFTER the migration, as one run
-- (before the nightly sync at 4:05pm San Francisco time can move a stay on).
--
-- It ALWAYS ends in an error, on purpose: the error rolls everything back (nothing is left behind)
-- and its message is the result, since the editor shows only the last statement. Expect:
--   ERROR: check 033: ALL PASS (rolled back)
-- followed by one line per case. INFO lines are counts to read, not tests. "SOME FAILED" means stop:
-- don't merge. There is no BEGIN: the editor runs the script as one implicit transaction, which an
-- error rolls back whole.
--
-- @requirements REQ-111

CREATE TEMP TABLE check_033 (n serial, name text, outcome text) ON COMMIT DROP;
GRANT ALL ON check_033 TO authenticated, anon;
GRANT USAGE ON SEQUENCE check_033_n_seq TO authenticated, anon;

-- The latest calendar codes per booking, as the backfill read them
CREATE TEMP TABLE codes_033 ON COMMIT DROP AS
WITH latest AS (
  SELECT external_id, max(updated_at) AS at FROM daytime_appointments GROUP BY external_id
)
SELECT d.external_id,
       array_agg(DISTINCT d.status) FILTER (WHERE d.status IS NOT NULL AND d.status <> 0) AS codes
FROM daytime_appointments d
JOIN latest l ON l.external_id = d.external_id AND d.updated_at = l.at
GROUP BY d.external_id;

DO $$
DECLARE
  bid uuid;
  orig text;
  state text;
  n integer;
  s text;
  ok boolean;
BEGIN
  -- 1. The change log table
  INSERT INTO check_033 (name, outcome) VALUES ('1 booking_status_changes has its columns',
    CASE WHEN (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public'
               AND table_name = 'booking_status_changes'
               AND column_name IN ('id', 'external_id', 'boarding_id', 'old_status', 'new_status', 'source', 'site_value', 'seen_at')) = 8
         THEN 'PASS' ELSE 'FAIL' END);

  INSERT INTO check_033 (name, outcome) VALUES ('2 RLS is on and there are no policies (service role only)',
    CASE WHEN (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.booking_status_changes'::regclass)
          AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'booking_status_changes')
         THEN 'PASS' ELSE 'FAIL' END);

  BEGIN
    INSERT INTO booking_status_changes (external_id, new_status, source) VALUES ('CHECK033', 'pending', 'guess');
    state := 'none';
  EXCEPTION WHEN check_violation THEN state := '23514';
  END;
  INSERT INTO check_033 (name, outcome) VALUES ('3 a source other than the five is refused',
    CASE WHEN state = '23514' THEN 'PASS' ELSE 'FAIL: ' || state END);

  INSERT INTO check_033 (name, outcome) VALUES ('4 sync_appointments.status_checked_at is a timestamptz',
    CASE WHEN (SELECT data_type FROM information_schema.columns WHERE table_schema = 'public'
               AND table_name = 'sync_appointments' AND column_name = 'status_checked_at') = 'timestamp with time zone'
         THEN 'PASS' ELSE 'FAIL' END);

  -- 5. The status constraint, tried on one real boarding (rolled back at the end)
  SELECT id, booking_status INTO bid, orig FROM boardings ORDER BY id LIMIT 1;
  BEGIN
    UPDATE boardings SET booking_status = 'cancelled' WHERE id = bid;
    state := 'none';
  EXCEPTION WHEN check_violation THEN state := '23514';
  END;
  INSERT INTO check_033 (name, outcome) VALUES ('5a a status outside the seven (''cancelled'') is refused',
    CASE WHEN state = '23514' THEN 'PASS' ELSE 'FAIL: ' || state END);

  ok := true;
  FOREACH s IN ARRAY ARRAY['confirmed', 'in_progress', 'completed', 'pending', 'declined', 'canceled', 'unknown'] LOOP
    BEGIN
      UPDATE boardings SET booking_status = s WHERE id = bid;
    EXCEPTION WHEN check_violation THEN ok := false;
    END;
  END LOOP;
  BEGIN
    UPDATE boardings SET booking_status = NULL WHERE id = bid;
  EXCEPTION WHEN check_violation THEN ok := false;
  END;
  INSERT INTO check_033 (name, outcome) VALUES ('5b each of the seven statuses, and none, is accepted',
    CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END);

  -- Put that boarding back as it was, so the backfill checks below read it as the migration left it
  UPDATE boardings SET booking_status = orig WHERE id = bid;

  -- 6. The backfill

  SELECT count(*) INTO n
  FROM boardings b JOIN codes_033 c ON c.external_id = regexp_replace(b.external_id, '_p\d+$', '')
  WHERE b.cancelled_at IS NULL AND b.booking_status = 'pending'
    AND cardinality(c.codes) = 1 AND c.codes[1] IN (1, 5, 6);
  INSERT INTO check_033 (name, outcome) VALUES ('6a no live boarding is still pending while its calendar says scheduled, in progress or completed',
    CASE WHEN n = 0 THEN 'PASS' ELSE 'FAIL: ' || n END);

  SELECT count(*) INTO n
  FROM boardings b JOIN codes_033 c ON c.external_id = regexp_replace(b.external_id, '_p\d+$', '')
  WHERE b.cancelled_at IS NULL AND coalesce(b.booking_status, 'confirmed') = 'confirmed' AND c.codes = ARRAY[2];
  INSERT INTO check_033 (name, outcome) VALUES ('6b no live boarding is confirmed while its calendar says requested (the reverse case)',
    CASE WHEN n = 0 THEN 'PASS' ELSE 'FAIL: ' || n END);

  SELECT count(*) INTO n
  FROM booking_status_changes l JOIN boardings b ON b.id = l.boarding_id
  WHERE l.source = 'backfill' AND b.booking_status IS DISTINCT FROM l.new_status;
  -- INFO, not a test: the old code, still live until the merge, may re-read a backfilled stay and write 'confirmed'
  INSERT INTO check_033 (name, outcome) VALUES ('INFO backfill rows whose boarding has moved on since (0 if run right after the migration): ' || n, 'INFO');

  SELECT count(*) INTO n FROM booking_status_changes
  WHERE source = 'backfill' AND (old_status <> 'pending' OR new_status NOT IN ('confirmed', 'in_progress', 'completed') OR site_value NOT IN ('1', '5', '6'));
  INSERT INTO check_033 (name, outcome) VALUES ('6d every backfill row moves a request to a status that counts, with its code',
    CASE WHEN n = 0 THEN 'PASS' ELSE 'FAIL: ' || n END);

  SELECT count(*) INTO n FROM booking_status_changes
  WHERE source = 'backfill'
    AND new_status IS DISTINCT FROM CASE site_value WHEN '1' THEN 'confirmed' WHEN '5' THEN 'in_progress' WHEN '6' THEN 'completed' END;
  INSERT INTO check_033 (name, outcome) VALUES ('6e each backfill row''s status is its code''s (1 confirmed, 5 in progress, 6 completed)',
    CASE WHEN n = 0 THEN 'PASS' ELSE 'FAIL: ' || n END);

  SELECT count(*) INTO n FROM booking_status_changes l JOIN boardings b ON b.id = l.boarding_id
  WHERE l.source = 'backfill' AND b.cancelled_at IS NOT NULL;
  INSERT INTO check_033 (name, outcome) VALUES ('6f the backfill touched no cancelled boarding',
    CASE WHEN n = 0 THEN 'PASS' ELSE 'FAIL: ' || n END);

  INSERT INTO check_033 (name, outcome)
  SELECT 'INFO backfilled bookings: ' || count(DISTINCT external_id)
         || ' (completed ' || count(DISTINCT external_id) FILTER (WHERE new_status = 'completed')
         || ', in progress ' || count(DISTINCT external_id) FILTER (WHERE new_status = 'in_progress')
         || ', confirmed ' || count(DISTINCT external_id) FILTER (WHERE new_status = 'confirmed')
         || '); read on 12-01: 36 (35, 1, 0)', 'INFO'
  FROM booking_status_changes WHERE source = 'backfill';

  INSERT INTO check_033 (name, outcome)
  SELECT 'INFO live bookings still pending: ' || count(DISTINCT regexp_replace(external_id, '_p\d+$', ''))
         || '; read on 12-01: 3', 'INFO'
  FROM boardings WHERE cancelled_at IS NULL AND booking_status = 'pending';
END;
$$;

-- 7. As a signed-in user (the app's role): the change log can be neither read nor written
SELECT set_config('request.jwt.claims',
  '{"role":"authenticated","sub":"00000000-0000-4000-8000-000000000033","email":"check@example.com"}', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  n integer;
  state text;
BEGIN
  BEGIN
    SELECT count(*) INTO n FROM booking_status_changes;
    state := 'read ' || n;
  EXCEPTION WHEN insufficient_privilege THEN state := 'refused';
  END;
  INSERT INTO check_033 (name, outcome) VALUES ('7a a signed-in user sees no change rows',
    CASE WHEN state IN ('read 0', 'refused') THEN 'PASS' ELSE 'FAIL: ' || state END);

  BEGIN
    INSERT INTO booking_status_changes (external_id, new_status, source) VALUES ('CHECK033', 'pending', 'detail');
    state := 'written';
  EXCEPTION WHEN insufficient_privilege THEN state := 'refused';
  END;
  INSERT INTO check_033 (name, outcome) VALUES ('7b a signed-in user cannot write a change row',
    CASE WHEN state = 'refused' THEN 'PASS' ELSE 'FAIL: ' || state END);
END;
$$;

RESET ROLE;

-- The result, as an error, so it shows in the editor and rolls everything back.
DO $$
DECLARE
  failed integer;
  report text;
BEGIN
  SELECT count(*) FILTER (WHERE outcome NOT IN ('PASS', 'INFO')),
         string_agg(n || '. ' || name || ': ' || outcome, E'\n' ORDER BY n)
  INTO failed, report FROM check_033;
  RAISE EXCEPTION E'check 033: % (rolled back)\n%',
    CASE WHEN failed = 0 THEN 'ALL PASS' ELSE 'SOME FAILED (' || failed || ')' END, report;
END;
$$;
