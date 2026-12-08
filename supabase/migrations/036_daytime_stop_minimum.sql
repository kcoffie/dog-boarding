-- Migration 036 (#387): the series stop holds a judged date only when at least 2 of its current DC/PG
-- series would go AND that is more than half (Kate, 12-08). Under 035 a day with one current visit was
-- held whenever that visit was replaced (1 of 1), on every read, so the cancelled dog stayed on the
-- roster and the nightly scan failed every night. A blank or broken page still can't clear a day: a
-- page judges a date only when it shows at least one DC/PG visit on it.
--
-- Only the stop's condition changes; the function is otherwise 035's. Then run
-- supabase/checks/036_daytime_stop_check.sql (must read ALL PASS).
--
-- @requirements REQ-613

BEGIN;

CREATE OR REPLACE FUNCTION sync_daytime_page(p_rows jsonb, p_judged_dates date[], p_fetched_at timestamptz)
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
  -- Held when at least 2 would go and that is more than half (036): one visit replaced on a quiet day is marked.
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
    IF v_leaving >= 2 AND v_leaving * 2 > v_current THEN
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

-- So the API sees the new function at once.
NOTIFY pgrst, 'reload schema';
