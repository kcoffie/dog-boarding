-- Migration 034: each payment stores how every night was priced (#314, REQ-045).
--
-- The pay breakdown image is drawn only from what was stored when the payment was made, so it
-- never changes and never disagrees with what was paid, whatever the booking site does later.
-- A new payment must carry `night_lines`: one entry per paid night, e.g.
--   "2099-06-15": { "percentage": 65, "dogs": [{"name": "…", "rate": 55}], "gross": 55,
--                   "share": 35.75, "dayDogs": [{"name": "…", "rate": 35}], "dayGross": 35,
--                   "credit": 22.75 }
-- A new trigger checks it; 031/032's functions are untouched. 032's update rule compares the
-- whole row, so stored lines can't be changed afterwards. Payments made before this migration
-- keep night_lines NULL (on 2026-12-06 there were 2, both deleted).
--
-- Order: run this BEFORE merging the #314 PR 1, then its check:
--   supabase/checks/034_payment_night_lines_check.sql -> "check 034: ALL PASS (rolled back)"
-- Then merge, check:deploy, and reload every open Payroll tab: an old tab's payment has no
-- night_lines and is refused (SQLSTATE QB004), with the error shown on the page.
-- 031's and 032's check scripts insert payments without lines: they switch this trigger off for
-- their own run (rolled back with everything else), so they still pass after 034.
--
-- Rounding: the page rounds share and credit to the cent with Intl (payroll.js toCents) from a
-- float; SQL works in exact decimals. They can differ on an exact half cent, so share and credit
-- are checked to within half a cent (plus float noise), not recomputed. The amount paid is
-- checked exactly: share + credit must equal the night's night_amounts.
--
-- Trigger on (expect 'O'; 031's and 032's checks switch it off inside their own rolled-back run):
--   SELECT tgenabled FROM pg_trigger WHERE tgname = 'payments_night_lines';
--
-- Drift check, any time after (expect 0 rows): a live payment made after 034 with no lines.
--   SELECT id FROM payments WHERE deleted_at IS NULL AND night_lines IS NULL
--     AND created_at > '<when 034 ran>';
--
-- Undo (then revert the code):
--   DROP TRIGGER payments_night_lines ON payments; DROP FUNCTION payment_night_lines_check();
--   DROP FUNCTION payment_line_number(jsonb, text, text);
--   ALTER TABLE payments DROP COLUMN night_lines;
--   (032's update rule refuses an UPDATE that changes a column, but dropping a column is DDL.)

BEGIN;

ALTER TABLE payments ADD COLUMN night_lines jsonb;

-- A number from a night's lines, or an error naming the night and the field.
CREATE FUNCTION payment_line_number(j jsonb, field text, night text) RETURNS numeric
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
BEGIN
  IF jsonb_typeof(j -> field) IS DISTINCT FROM 'number' THEN
    RAISE EXCEPTION USING ERRCODE = 'QB004',
      MESSAGE = format('night %s: %s must be a number', night, field);
  END IF;
  RETURN (j ->> field)::numeric;
END;
$$;
-- The trigger runs as the signed-in user and calls it, so signed-in users (not anon) may execute it.
REVOKE EXECUTE ON FUNCTION payment_line_number(jsonb, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION payment_line_number(jsonb, text, text) TO authenticated, service_role;

CREATE FUNCTION payment_night_lines_check() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  -- Half a cent, plus room for the page's float noise.
  tolerance constant numeric := 0.00501;
  line_keys text[];
  night_dates text[];
  night text;
  line jsonb;
  dog jsonb;
  list text;
  pct numeric;
  sums numeric[];
  share numeric;
  credit numeric;
  following boolean;
BEGIN
  IF jsonb_typeof(NEW.night_lines) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION USING ERRCODE = 'QB004',
      MESSAGE = format('payment %s: night_lines must be an object of night -> lines (reload the Payroll page)', NEW.id);
  END IF;

  SELECT array_agg(k ORDER BY k) INTO line_keys FROM jsonb_object_keys(NEW.night_lines) AS k;
  SELECT array_agg(to_char(d, 'YYYY-MM-DD') ORDER BY d) INTO night_dates FROM unnest(NEW.dates) AS d;
  IF line_keys IS DISTINCT FROM night_dates THEN
    RAISE EXCEPTION USING ERRCODE = 'QB004',
      MESSAGE = format('payment %s: night_lines nights do not match the dates', NEW.id);
  END IF;

  FOR night, line IN SELECT k, v FROM jsonb_each(NEW.night_lines) AS e(k, v) ORDER BY k LOOP
    IF jsonb_typeof(line) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION USING ERRCODE = 'QB004', MESSAGE = format('night %s: lines must be an object', night);
    END IF;

    pct := payment_line_number(line, 'percentage', night);
    IF pct < 0 OR pct > 100 THEN
      RAISE EXCEPTION USING ERRCODE = 'QB004', MESSAGE = format('night %s: percentage must be 0 to 100', night);
    END IF;

    -- sums[1] = the night's dogs, sums[2] = the day dogs.
    sums := ARRAY[0, 0]::numeric[];
    FOR i IN 1..2 LOOP
      list := CASE i WHEN 1 THEN 'dogs' ELSE 'dayDogs' END;
      IF jsonb_typeof(line -> list) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION USING ERRCODE = 'QB004', MESSAGE = format('night %s: %s must be a list', night, list);
      END IF;
      FOR dog IN SELECT * FROM jsonb_array_elements(line -> list) LOOP
        IF jsonb_typeof(dog) IS DISTINCT FROM 'object'
           OR jsonb_typeof(dog -> 'name') IS DISTINCT FROM 'string'
           OR btrim(dog ->> 'name') = '' THEN
          RAISE EXCEPTION USING ERRCODE = 'QB004', MESSAGE = format('night %s: each of %s needs a name', night, list);
        END IF;
        IF payment_line_number(dog, 'rate', night) < 0 THEN
          RAISE EXCEPTION USING ERRCODE = 'QB004', MESSAGE = format('night %s: a rate in %s is negative', night, list);
        END IF;
        sums[i] := sums[i] + (dog ->> 'rate')::numeric;
      END LOOP;
    END LOOP;

    IF payment_line_number(line, 'gross', night) <> round(sums[1], 2) THEN
      RAISE EXCEPTION USING ERRCODE = 'QB004', MESSAGE = format('night %s: gross is not the sum of the dogs'' rates', night);
    END IF;
    IF payment_line_number(line, 'dayGross', night) <> round(sums[2], 2) THEN
      RAISE EXCEPTION USING ERRCODE = 'QB004', MESSAGE = format('night %s: dayGross is not the sum of the day rates', night);
    END IF;

    share := payment_line_number(line, 'share', night);
    credit := payment_line_number(line, 'credit', night);
    IF share < 0 OR share <> round(share, 2) OR credit < 0 OR credit <> round(credit, 2) THEN
      RAISE EXCEPTION USING ERRCODE = 'QB004', MESSAGE = format('night %s: share and credit must be whole cents, not negative', night);
    END IF;
    IF abs(share - sums[1] * pct / 100) > tolerance THEN
      RAISE EXCEPTION USING ERRCODE = 'QB004', MESSAGE = format('night %s: share is not gross × percentage', night);
    END IF;
    IF abs(credit - sums[2] * pct / 100) > tolerance THEN
      RAISE EXCEPTION USING ERRCODE = 'QB004', MESSAGE = format('night %s: credit is not dayGross × percentage', night);
    END IF;

    following := night::date = ANY (coalesce(NEW.following_day_nights, '{}'));
    IF NOT following AND (jsonb_array_length(line -> 'dayDogs') > 0 OR credit <> 0) THEN
      RAISE EXCEPTION USING ERRCODE = 'QB004',
        MESSAGE = format('night %s: a daytime credit without "worked following day"', night);
    END IF;

    IF share + credit IS DISTINCT FROM (NEW.night_amounts ->> night)::numeric THEN
      RAISE EXCEPTION USING ERRCODE = 'QB004',
        MESSAGE = format('night %s: share + credit (%s) is not the amount paid for the night (%s)',
          night, share + credit, NEW.night_amounts ->> night);
    END IF;
  END LOOP;

  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION payment_night_lines_check() FROM PUBLIC;

CREATE TRIGGER payments_night_lines
  BEFORE INSERT ON payments
  FOR EACH ROW EXECUTE FUNCTION payment_night_lines_check();

COMMIT;

-- So the API sees night_lines at once (otherwise the page's insert fails until PostgREST reloads).
NOTIFY pgrst, 'reload schema';
