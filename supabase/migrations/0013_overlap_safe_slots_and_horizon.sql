-- 0013_overlap_safe_slots_and_horizon.sql
-- Fix forward on 0010-0012 (immutable).
--
-- 1. check_capacity: with overlapping services (e.g. lunch 18:00-20:00 / 45 min
--    and dinner 19:00-22:00 / 30 min) the guest form offers the UNION of every
--    service's slot grid, but the function picked ONE service by window (earliest
--    start) and then rejected times that were on another service's grid. The
--    service is now chosen among those whose window contains the time AND whose
--    slot grid includes it, so every offered slot is bookable.
-- 2. get_public_settings: also expose booking_horizon_days so the guest date
--    picker can stop at the booking horizon.

create or replace function public.check_capacity(p_date date, p_time text, p_guests integer)
 returns text
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  s settings%rowtype;
  now_local timestamp;
  t_min int;
  rule record;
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

  -- The effective service (weekly rule adjusted by this date's overrides)
  -- whose seating window contains this time AND on whose slot grid
  -- (first_seating + k * slot length) the time falls. Only exact seating slots
  -- are bookable; with overlapping services the time may be on any one grid.
  -- greatest(...,1): a slot length of 0 would otherwise divide by zero / spin.
  select e.* into rule
    from effective_services(p_date) e
   where hhmm_to_min(e.first_seating) <= t_min and t_min <= hhmm_to_min(e.last_seating)
     and (t_min - hhmm_to_min(e.first_seating)) % greatest(coalesce(e.slot_minutes, 30), 1) = 0
   order by e.first_seating, e.service
   limit 1;
  if not found then return 'closed'; end if;

  step := greatest(coalesce(rule.slot_minutes, 30), 1);

  -- Manager stop-sell: the slot is not offered; capacity is untouched.
  if exists (
    select 1 from date_overrides o
     where o.date = p_date and o.kind = 'stop_sell'
       and (o.service is null or o.service = rule.service)
       and hhmm_to_min(o.first_seating) <= t_min and t_min <= hhmm_to_min(o.last_seating)
  ) then
    return 'stopped';
  end if;

  cap := rule.max_covers;
  pacing := rule.pacing_max_covers;

  -- A special opening created without a capacity has nothing to enforce.
  if cap is null then return null; end if;

  cap := floor(cap * (1 + s.overbook_pct / 100.0));
  turn := turn_minutes(p_guests);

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

create or replace function public.get_public_settings()
 returns jsonb
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select jsonb_build_object(
    'response_sla_hours', response_sla_hours,
    'max_party_size_online', max_party_size_online,
    'booking_horizon_days', booking_horizon_days)
    from settings limit 1
$function$;
