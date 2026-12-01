-- Migration 033 (#399): a booking's status on the booking site decides whether it counts in pay.
-- Design note: docs/specs/399-booking-status-design-note.md. ADR-013. REQ-111.
--
--  1. booking_status_changes: one row per boarding per real status change (who saw it: calendar,
--     page, sweep, detail, backfill). Service role only (RLS on, no policies).
--  2. sync_appointments.status_checked_at: when the nightly past-request sweep last opened the booking.
--  3. Backfill, with no booking-site requests: a live boarding still held as 'pending' whose latest
--     calendar scan (daytime_appointments, at that booking's newest updated_at) shows exactly one code,
--     and that code is 1, 5 or 6, takes the mapped status (1 confirmed, 5 in_progress, 6 completed),
--     logged with source 'backfill'. Anything else is left as it is and listed in a NOTICE.
--     Read on 2026-12-01: 36 bookings (35 completed, 1 in progress); 3 stay pending.
--     Without it those real past stays would leave pay once the code ships.
--  4. A CHECK on boardings.booking_status: the seven statuses, or null. Stops first if a row holds
--     anything else.
--
-- Runs in one transaction: a re-run fails at its first statement (the table exists) and changes nothing.
-- Then run supabase/checks/033_booking_status_check.sql (must read ALL PASS).
--
-- @requirements REQ-111

BEGIN;

CREATE TABLE booking_status_changes (
  id          bigserial PRIMARY KEY,
  external_id text        NOT NULL,                                   -- the bare booking ID (no _pN)
  boarding_id uuid        REFERENCES boardings(id) ON DELETE SET NULL,
  old_status  text,
  new_status  text        NOT NULL,
  source      text        NOT NULL CHECK (source IN ('calendar', 'page', 'sweep', 'detail', 'backfill')),
  site_value  text,                                                   -- the calendar code or the page's text
  seen_at     timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE booking_status_changes ENABLE ROW LEVEL SECURITY;
CREATE INDEX booking_status_changes_external_id_seen_at ON booking_status_changes (external_id, seen_at);

ALTER TABLE sync_appointments ADD COLUMN status_checked_at timestamptz;

-- 3. Backfill from the calendar codes already stored
CREATE TEMP TABLE backfill_033 ON COMMIT DROP AS
WITH latest AS (
  SELECT external_id, max(updated_at) AS at
  FROM daytime_appointments
  GROUP BY external_id
),
codes AS (
  SELECT d.external_id,
         array_agg(DISTINCT d.status) FILTER (WHERE d.status IS NOT NULL AND d.status <> 0) AS codes
  FROM daytime_appointments d
  JOIN latest l ON l.external_id = d.external_id AND d.updated_at = l.at
  GROUP BY d.external_id
)
SELECT b.id AS boarding_id,
       regexp_replace(b.external_id, '_p\d+$', '') AS booking,
       c.codes,
       CASE WHEN cardinality(c.codes) = 1 THEN
         CASE c.codes[1] WHEN 1 THEN 'confirmed' WHEN 5 THEN 'in_progress' WHEN 6 THEN 'completed' END
       END AS new_status
FROM boardings b
LEFT JOIN codes c ON c.external_id = regexp_replace(b.external_id, '_p\d+$', '')
WHERE b.cancelled_at IS NULL
  AND b.booking_status = 'pending';

UPDATE boardings b
SET booking_status = t.new_status
FROM backfill_033 t
WHERE b.id = t.boarding_id AND t.new_status IS NOT NULL;

INSERT INTO booking_status_changes (external_id, boarding_id, old_status, new_status, source, site_value)
SELECT booking, boarding_id, 'pending', new_status, 'backfill', codes[1]::text
FROM backfill_033
WHERE new_status IS NOT NULL;

DO $$
DECLARE
  done_bookings integer;
  left_list text;
BEGIN
  SELECT count(DISTINCT booking) INTO done_bookings FROM backfill_033 WHERE new_status IS NOT NULL;
  SELECT string_agg(DISTINCT booking || ' (codes ' || coalesce(array_to_string(codes, '/'), 'none') || ')', ', ')
    INTO left_list FROM backfill_033 WHERE new_status IS NULL;
  RAISE NOTICE 'backfill 033: % booking(s) moved on; left pending: %', done_bookings, coalesce(left_list, 'none');
END;
$$;

-- 4. Only the seven statuses from here on
DO $$
DECLARE
  bad text;
BEGIN
  SELECT string_agg(DISTINCT booking_status, ', ') INTO bad
  FROM boardings
  WHERE booking_status IS NOT NULL
    AND booking_status NOT IN ('confirmed', 'in_progress', 'completed', 'pending', 'declined', 'canceled', 'unknown');
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'stop: boardings hold status(es) outside the seven: %', bad;
  END IF;
END;
$$;

ALTER TABLE boardings ADD CONSTRAINT boardings_booking_status_check
  CHECK (booking_status IS NULL
    OR booking_status IN ('confirmed', 'in_progress', 'completed', 'pending', 'declined', 'canceled', 'unknown'));

COMMIT;
