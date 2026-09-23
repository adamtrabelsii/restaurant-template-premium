-- supabase/migrations/0008_phone_cap_hardening.sql
--
-- Fixes to the per-phone pending cap introduced in 0007:
--   * the cap key is now DIGITS ONLY, so blank/garbage phones no longer share
--     one key; the cap applies only when the phone has at least 6 digits
--   * the key is canonical: the LAST 9 DIGITS, so '0034600123456',
--     '+34600123456' and '600123456' count as the same phone
--   * documents reservation_holds_seats()

CREATE OR REPLACE FUNCTION public.request_reservation(p_date date, p_time text, p_guests integer, p_name text, p_email text, p_phone text, p_notes text, p_locale text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_reason text;
  v_id uuid;
  v_phone text;
  v_open int;
  v_max int;
begin
  perform pg_advisory_xact_lock(hashtext(p_date::text));

  -- Soft abuse limit: at most max_pending_per_phone open pending requests
  -- per phone number. Formatting and country prefix are ignored (compare the
  -- last 9 digits); phones with fewer than 6 digits are not capped at all.
  v_phone := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
  if length(v_phone) >= 6 then
    v_phone := right(v_phone, 9);
    select max_pending_per_phone into v_max from settings limit 1;
    select count(*) into v_open
      from reservations r
     where r.status = 'pending'
       and reservation_holds_seats(r.status, r.created_at)
       and r.date >= (now() at time zone (select timezone from settings limit 1))::date
       and length(regexp_replace(coalesce(r.phone, ''), '\D', '', 'g')) >= 6
       and right(regexp_replace(coalesce(r.phone, ''), '\D', '', 'g'), 9) = v_phone;
    if v_open >= v_max then
      raise exception 'too_many_requests' using errcode = 'P0001';
    end if;
  end if;

  v_reason := check_capacity(p_date, p_time, p_guests);
  if v_reason is not null then
    raise exception '%', v_reason using errcode = 'P0001';
  end if;
  insert into reservations (date, time, guests, name, email, phone, notes, locale, status)
  values (p_date, p_time, p_guests, p_name, p_email, p_phone, p_notes, p_locale, 'pending')
  returning id into v_id;
  return v_id;
end;
$function$;

comment on function reservation_holds_seats(text, timestamptz) is
  'Does a reservation row hold seats right now? confirmed/seated always do. pending holds seats until settings.pending_hold_hours after created_at, including admin-created and past-date pending rows. If settings is missing or pending_hold_hours is NULL, pending rows never hold seats. All other statuses do not hold seats.';
