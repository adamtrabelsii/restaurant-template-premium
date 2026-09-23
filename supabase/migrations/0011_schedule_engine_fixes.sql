-- supabase/migrations/0011_schedule_engine_fixes.sql
--
-- Review fixes for 0010_schedule_engine.sql:
--   * a special opening (hours override for a service the weekly schedule does
--     not have that day) falls back to the restaurant's normal limits instead
--     of being unlimited, and uses the slot length of a same-named rule;
--   * check_capacity picks the service deterministically on equal first_seating;
--   * accurate function comment;
--   * length limits on override notes.

alter table date_overrides add constraint date_overrides_public_note_len_check
  check (char_length(public_note) <= 300);
alter table date_overrides add constraint date_overrides_internal_note_len_check
  check (char_length(internal_note) <= 500);

create or replace function effective_services(p_date date)
returns table(service text, first_seating text, last_seating text, slot_minutes int,
              max_covers int, pacing_max_covers int, max_large_parties int)
language sql
stable
security definer
set search_path = public
as $$
  with base as (
    select r.service, r.first_seating, r.last_seating, r.slot_minutes,
           r.max_covers, r.pacing_max_covers, r.max_large_parties
      from service_rules r
     where r.weekday = extract(dow from p_date)::int and r.active
  ),
  closed as (
    select o.service from date_overrides o where o.date = p_date and o.kind = 'closed'
  )
  select b.service,
         coalesce(h.first_seating, b.first_seating),
         coalesce(h.last_seating, b.last_seating),
         b.slot_minutes,
         coalesce(c.max_covers, h.max_covers, b.max_covers),
         coalesce(c.pacing_max_covers, h.pacing_max_covers, b.pacing_max_covers),
         b.max_large_parties
    from base b
    left join lateral (
      select o.* from date_overrides o
       where o.date = p_date and o.kind = 'hours' and (o.service is null or o.service = b.service)
       order by (o.service is null) limit 1) h on true
    left join lateral (
      select o.* from date_overrides o
       where o.date = p_date and o.kind = 'capacity' and (o.service is null or o.service = b.service)
       order by (o.service is null) limit 1) c on true
   where not exists (select 1 from closed x where x.service is null or x.service = b.service)
  union all
  -- Special opening: an hours override that names a service the weekly schedule
  -- does not have that day (for example opening on a normally closed Monday).
  -- Limits not given by the override fall back to the restaurant's normal ones;
  -- the slot length comes from a rule of the same name if one exists.
  select o.service, o.first_seating, o.last_seating,
         coalesce((select r.slot_minutes from service_rules r where r.service = o.service
                    order by r.active desc, r.weekday limit 1), 30),
         coalesce(c.max_covers, o.max_covers, (select max(r.max_covers) from service_rules r where r.active)),
         coalesce(c.pacing_max_covers, o.pacing_max_covers, (select max(r.pacing_max_covers) from service_rules r where r.active)),
         (select max(r.max_large_parties) from service_rules r where r.active)
    from date_overrides o
    left join lateral (
      select o2.* from date_overrides o2
       where o2.date = p_date and o2.kind = 'capacity' and (o2.service is null or o2.service = o.service)
       order by (o2.service is null) limit 1) c on true
   where o.date = p_date and o.kind = 'hours' and o.service is not null
     and not exists (select 1 from base b where b.service = o.service)
     and not exists (select 1 from date_overrides x
                      where x.date = p_date and x.kind = 'closed' and (x.service is null or x.service = o.service))
$$;

create or replace function check_capacity(p_date date, p_time text, p_guests int)
returns text
language plpgsql
security definer
set search_path = public
as $$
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
  -- whose seating window contains this time.
  select e.* into rule
    from effective_services(p_date) e
   where hhmm_to_min(e.first_seating) <= t_min and t_min <= hhmm_to_min(e.last_seating)
   order by e.first_seating, e.service
   limit 1;
  if not found then return 'closed'; end if;

  -- greatest(...,1): a slot length of 0 would make the loop below spin forever.
  step := greatest(coalesce(rule.slot_minutes, 30), 1);
  -- Only exact seating slots (first_seating + k * slot length) are bookable.
  if (t_min - hhmm_to_min(rule.first_seating)) % step <> 0 then return 'closed'; end if;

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
$$;

comment on function check_capacity(date, text, int) is
  'NULL = the party fits (or there is nothing to enforce). Reason codes: invalid_input, party_too_large, too_soon, too_far, closed (outside the effective schedule or off the slot grid), stopped (manager stop-sell), full, pacing, large_parties. Staff inserts made directly into reservations bypass this and the advisory lock (accepted).';
