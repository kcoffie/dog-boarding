-- Migration 035 (#387): a daytime visit the booking site no longer shows is marked, not kept as current.
-- Design note: docs/specs/387-stale-daytime-rows-design-note.md (architect findings 1-12, Kate's answers 12-08).
--
--  1. daytime_appointments.seen_at: when the page that last showed the row was fetched.
--     daytime_appointments.gone_at: set when a page that covered the row's date didn't show it; null = current.
--  2. sync_daytime_page(rows, judged_dates, fetched_at): one call per schedule page. Saves the page's rows
--     and marks the DC/PG rows of the judged dates that the page didn't show, in one statement's time:
--       - a row already written by a newer read (seen_at, or gone_at, later than fetched_at) is left alone;
--       - only rows last seen before fetched_at are marked, so a slow run never marks a newer run's rows;
--       - a judged date where more than half of its current series would go is held (not marked) and returned.
--     Service role only.
--  3. Existing rows: seen_at starts as synced_at; gone_at null. Older weeks stay unmarked (Kate, 12-08).
--
-- Runs in one transaction. Then run supabase/checks/035_daytime_gone_check.sql (must read ALL PASS), both
-- before the #387 code deploys: the roster's read filters gone_at and fails without the column.
--
-- @requirements REQ-613

BEGIN;

ALTER TABLE daytime_appointments ADD COLUMN seen_at timestamptz;
ALTER TABLE daytime_appointments ADD COLUMN gone_at timestamptz;
-- The backfill is not a change to the visits: keep updated_at (the roster's "as of" fallback) as it was
ALTER TABLE daytime_appointments DISABLE TRIGGER daytime_appointments_set_updated_at;
UPDATE daytime_appointments SET seen_at = synced_at;
ALTER TABLE daytime_appointments ENABLE TRIGGER daytime_appointments_set_updated_at;
-- A default so the code running before the deploy (a plain upsert, no seen_at) keeps writing.
ALTER TABLE daytime_appointments ALTER COLUMN seen_at SET DEFAULT now();
ALTER TABLE daytime_appointments ALTER COLUMN seen_at SET NOT NULL;

CREATE INDEX daytime_appts_current_date_idx
  ON daytime_appointments (appointment_date)
  WHERE gone_at IS NULL;

-- One schedule visit as the page parser gives it (src/lib/scraper/daytimeSchedule.js).
CREATE TYPE daytime_page_row AS (
  external_id text, series_id text, appointment_date date, worker_external_id integer,
  service_category text, service_cat_id integer, service_id integer, title text, status integer,
  start_ts bigint, day_ts bigint, display_time text, client_uid integer, client_name text,
  pet_ids integer[], pet_names text[], is_pickup boolean, is_multiday_start boolean, is_multiday_end boolean
);

CREATE FUNCTION sync_daytime_page(p_rows jsonb, p_judged_dates date[], p_fetched_at timestamptz)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_rows     daytime_page_row[];
  v_upserted integer := 0;
  v_marked   integer := 0;
  v_held     date[]  := '{}';
  v_mark     date[]  := '{}';
  d          date;
  v_current  integer;
  v_leaving  integer;
BEGIN
  IF p_fetched_at IS NULL THEN
    RAISE EXCEPTION 'sync_daytime_page: fetched_at is required';
  END IF;

  -- One row per (external_id, appointment_date); the last one in the page wins, as before.
  SELECT coalesce(array_agg(r ORDER BY (r).external_id, (r).appointment_date), '{}')
  INTO v_rows
  FROM (
    SELECT DISTINCT ON (x.external_id, x.appointment_date) x::daytime_page_row AS r
    FROM jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) WITH ORDINALITY AS e(value, ord),
         jsonb_populate_record(NULL::daytime_page_row, e.value) AS x
    WHERE x.external_id IS NOT NULL AND x.appointment_date IS NOT NULL
    ORDER BY x.external_id, x.appointment_date, e.ord DESC
  ) AS page;

  -- The series stop, counted before this page is saved: of a judged date's current DC/PG series,
  -- how many are not on this page (check-in leftovers keep their series, so they don't count).
  FOREACH d IN ARRAY coalesce(p_judged_dates, '{}'::date[]) LOOP
    SELECT count(DISTINCT coalesce(t.series_id, 'id:' || t.external_id)),
           count(DISTINCT coalesce(t.series_id, 'id:' || t.external_id)) FILTER (
             WHERE NOT EXISTS (
               SELECT 1 FROM unnest(v_rows) AS i
               WHERE i.appointment_date = d
                 AND coalesce(i.series_id, 'id:' || i.external_id) = coalesce(t.series_id, 'id:' || t.external_id)))
    INTO v_current, v_leaving
    FROM daytime_appointments t
    WHERE t.appointment_date = d
      AND t.service_category IN ('DC', 'PG')
      AND t.gone_at IS NULL
      AND t.seen_at < p_fetched_at;
    IF v_leaving * 2 > v_current THEN
      v_held := v_held || d;
    ELSE
      v_mark := v_mark || d;
    END IF;
  END LOOP;

  -- Save the page's rows. A row a newer read already wrote, or marked gone, is left as it is.
  WITH up AS (
    INSERT INTO daytime_appointments AS t (
      external_id, series_id, appointment_date, worker_external_id, service_category, service_cat_id,
      service_id, title, status, start_ts, day_ts, display_time, client_uid, client_name, pet_ids,
      pet_names, is_pickup, is_multiday_start, is_multiday_end, synced_at, seen_at, gone_at)
    SELECT i.external_id, i.series_id, i.appointment_date, i.worker_external_id, i.service_category,
           i.service_cat_id, i.service_id, i.title, i.status, i.start_ts, i.day_ts, i.display_time,
           i.client_uid, i.client_name, i.pet_ids, i.pet_names, coalesce(i.is_pickup, false),
           coalesce(i.is_multiday_start, false), coalesce(i.is_multiday_end, false), now(), p_fetched_at, NULL
    FROM unnest(v_rows) AS i
    ON CONFLICT (external_id, appointment_date) DO UPDATE SET
      series_id = excluded.series_id, worker_external_id = excluded.worker_external_id,
      service_category = excluded.service_category, service_cat_id = excluded.service_cat_id,
      service_id = excluded.service_id, title = excluded.title, status = excluded.status,
      start_ts = excluded.start_ts, day_ts = excluded.day_ts, display_time = excluded.display_time,
      client_uid = excluded.client_uid, client_name = excluded.client_name, pet_ids = excluded.pet_ids,
      pet_names = excluded.pet_names, is_pickup = excluded.is_pickup,
      is_multiday_start = excluded.is_multiday_start, is_multiday_end = excluded.is_multiday_end,
      synced_at = now(), seen_at = excluded.seen_at, gone_at = NULL
    WHERE t.seen_at <= excluded.seen_at
      AND (t.gone_at IS NULL OR t.gone_at <= excluded.seen_at)
    RETURNING 1
  )
  SELECT count(*) INTO v_upserted FROM up;

  -- Mark the judged dates' DC/PG rows this page didn't show, if no newer read has seen them.
  WITH marked AS (
    UPDATE daytime_appointments t SET gone_at = p_fetched_at
    WHERE t.appointment_date = ANY (v_mark)
      AND t.service_category IN ('DC', 'PG')
      AND t.gone_at IS NULL
      AND t.seen_at < p_fetched_at
      AND NOT EXISTS (
        SELECT 1 FROM unnest(v_rows) AS i
        WHERE i.external_id = t.external_id AND i.appointment_date = t.appointment_date)
    RETURNING 1
  )
  SELECT count(*) INTO v_marked FROM marked;

  RETURN jsonb_build_object('upserted', v_upserted, 'marked', v_marked, 'held', to_jsonb(v_held));
END;
$$;

REVOKE ALL ON FUNCTION sync_daytime_page(jsonb, date[], timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION sync_daytime_page(jsonb, date[], timestamptz) TO service_role;

COMMIT;

-- So the API sees the function and columns at once.
NOTIFY pgrst, 'reload schema';
