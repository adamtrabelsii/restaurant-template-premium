-- supabase/migrations/0007_reservation_approval.sql
--
-- Phase 3: manager approval flow (design doc §5).
--   * new statuses: declined, expired, completed
--   * pending requests stop holding seats after settings.pending_hold_hours
--   * decide_reservation(): approve/decline a pending request
--   * expire_pending_reservations(): flip stale pending rows to expired
--   * per-phone cap on open pending requests (soft abuse limit)

-- ---- statuses and columns -------------------------------------------------
alter table reservations drop constraint reservations_status_check;
alter table reservations add constraint reservations_status_check
  check (status in ('pending','confirmed','cancelled','seated','no_show','declined','expired','completed'));

alter table reservations add column if not exists decided_at timestamptz;
alter table reservations add column if not exists decline_reason text;

alter table settings add column if not exists max_pending_per_phone int not null default 3
  check (max_pending_per_phone >= 1);

-- ---- does this row hold seats right now? ---------------------------------
-- confirmed/seated always do. pending does only until pending_hold_hours have
-- passed since it was created (the daily cron later marks it 'expired'; the
-- seats are released immediately regardless of when the cron runs).
create or replace function reservation_holds_seats(p_status text, p_created_at timestamptz)
returns boolean
language sql stable
set search_path = public
as $$
  select case
    when p_status in ('confirmed', 'seated') then true
    when p_status = 'pending' then
      p_created_at > now() - make_interval(hours => (select pending_hold_hours from settings limit 1))
    else false
  end
$$;
revoke all on function reservation_holds_seats(text, timestamptz) from public, anon, authenticated;

-- ---- check_capacity: count only rows that still hold seats ----------------
CREATE OR REPLACE FUNCTION public.check_capacity(p_date date, p_time text, p_guests integer)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  s settings%rowtype;
  now_local timestamp;
  t_min int;
  rule service_rules%rowtype;
  ovr date_overrides%rowtype;
  cap int;
  pacing int;
  turn int;
  step int;
  cur int;
  occupied int;
  arriving int;
  large_count int;
begin
  if p_date is null or p_time is null or p_guests is null or p_guests < 1
     or p_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$' then
    return 'invalid_input';
  end if;

  select * into s from settings limit 1;
  now_local := now() at time zone s.timezone;
  t_min := hhmm_to_min(p_time);

  if p_guests > s.max_party_size_online then return 'party_too_large'; end if;
  if (p_date + p_time::time) < now_local + make_interval(mins => s.cutoff_minutes) then
    return 'too_soon';
  end if;
  if p_date > now_local::date + s.booking_horizon_days then return 'too_far'; end if;

  -- The weekly rule whose seating window contains this time.
  select * into rule
    from service_rules
   where weekday = extract(dow from p_date)::int
     and active
     and hhmm_to_min(first_seating) <= t_min
     and t_min <= hhmm_to_min(last_seating)
   order by first_seating
   limit 1;

  cap := rule.max_covers;
  pacing := rule.pacing_max_covers;

  -- A per-date capacity override wins (service-specific beats all-services).
  select * into ovr
    from date_overrides
   where date = p_date
     and kind = 'capacity'
     and (service is null or service = rule.service)
   order by (service is null)
   limit 1;
  if found then
    cap := coalesce(ovr.max_covers, cap);
    pacing := coalesce(ovr.pacing_max_covers, pacing);
  end if;

  -- No capacity info at all for this time (e.g. a special opening on a
  -- normally closed day with no override capacity): nothing to enforce yet.
  -- Phase 4's admin UI will let such overrides carry capacity.
  if cap is null then return null; end if;

  cap := floor(cap * (1 + s.overbook_pct / 100.0));
  turn := turn_minutes(p_guests);
  -- greatest(...,1): slot_minutes has no CHECK > 0, and a 0 here would make
  -- the loop below spin forever.
  step := greatest(coalesce(rule.slot_minutes, 30), 1);

  -- Seats: for every slot boundary the new party would be seated, everyone
  -- already seated then plus manual blocks plus this party must fit.
  cur := t_min;
  while cur < t_min + turn loop
    select coalesce(sum(r.guests), 0) into occupied
      from reservations r
     where r.date = p_date
       and reservation_holds_seats(r.status, r.created_at)
       and hhmm_to_min(r.time) <= cur
       and cur < hhmm_to_min(r.time) + turn_minutes(r.guests);
    occupied := occupied + coalesce((
      select sum(b.covers_blocked) from capacity_blocks b
       where b.date = p_date
         and hhmm_to_min(b.start_time) <= cur
         and cur < hhmm_to_min(b.end_time)), 0);
    if occupied + p_guests > cap then return 'full'; end if;
    cur := cur + step;
  end loop;

  -- Pacing: how many guests are already arriving in this exact slot.
  if pacing is not null then
    select coalesce(sum(r.guests), 0) into arriving
      from reservations r
     where r.date = p_date
       and reservation_holds_seats(r.status, r.created_at)
       and hhmm_to_min(r.time) = t_min;
    if arriving + p_guests > pacing then return 'pacing'; end if;
  end if;

  -- Large parties per service (stand-in for "I only own two big tables").
  if p_guests >= s.large_party_threshold and rule.max_large_parties is not null then
    select count(*) into large_count
      from reservations r
     where r.date = p_date
       and reservation_holds_seats(r.status, r.created_at)
       and r.guests >= s.large_party_threshold
       and hhmm_to_min(r.time) between hhmm_to_min(rule.first_seating) and hhmm_to_min(rule.last_seating);
    if large_count + 1 > rule.max_large_parties then return 'large_parties'; end if;
  end if;

  return null;
end;
$function$;

-- ---- request_reservation: per-phone cap ----------------------------------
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
  -- per phone number (formatting ignored).
  v_phone := regexp_replace(coalesce(p_phone, ''), '[^0-9+]', '', 'g');
  select max_pending_per_phone into v_max from settings limit 1;
  select count(*) into v_open
    from reservations r
   where r.status = 'pending'
     and reservation_holds_seats(r.status, r.created_at)
     and r.date >= (now() at time zone (select timezone from settings limit 1))::date
     and regexp_replace(coalesce(r.phone, ''), '[^0-9+]', '', 'g') = v_phone;
  if v_open >= v_max then
    raise exception 'too_many_requests' using errcode = 'P0001';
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

-- ---- decide_reservation --------------------------------------------------
create or replace function decide_reservation(p_id uuid, p_action text, p_reason text)
returns reservations
language plpgsql
security definer
set search_path = public
as $$
declare
  v reservations%rowtype;
begin
  if p_action not in ('approve', 'decline') then
    raise exception 'invalid_action' using errcode = 'P0001';
  end if;

  select * into v from reservations where id = p_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v.status <> 'pending' then
    raise exception 'not_pending' using errcode = 'P0001';
  end if;
  if not reservation_holds_seats(v.status, v.created_at) then
    -- stale: its seats were already released, so approving could overbook.
    raise exception 'lapsed' using errcode = 'P0001';
  end if;

  if p_action = 'approve' then
    update reservations set status = 'confirmed', decided_at = now()
     where id = p_id returning * into v;
  else
    update reservations
       set status = 'declined',
           decided_at = now(),
           decline_reason = nullif(left(trim(coalesce(p_reason, '')), 500), '')
     where id = p_id returning * into v;
  end if;
  return v;
end;
$$;

-- ---- expire_pending_reservations ------------------------------------------
create or replace function expire_pending_reservations()
returns setof reservations
language sql
security definer
set search_path = public
as $$
  update reservations r
     set status = 'expired', decided_at = now()
   where r.status = 'pending'
     and r.created_at <= now() - make_interval(hours => (select pending_hold_hours from settings limit 1))
  returning r.*;
$$;

-- ---- privileges: server (service_role) only ------------------------------
revoke all on function decide_reservation(uuid, text, text) from public, anon, authenticated;
revoke all on function expire_pending_reservations() from public, anon, authenticated;
grant execute on function decide_reservation(uuid, text, text) to service_role;
grant execute on function expire_pending_reservations() to service_role;

comment on function decide_reservation(uuid, text, text) is
  'Approve or decline a PENDING, non-lapsed request. Errors (exception message): invalid_action, not_found, not_pending, lapsed. Server only.';
comment on function expire_pending_reservations() is
  'Marks pending rows older than settings.pending_hold_hours as expired and returns them. Seats are released by reservation_holds_seats() regardless of when this runs. Server only.';
