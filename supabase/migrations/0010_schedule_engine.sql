-- supabase/migrations/0010_schedule_engine.sql
--
-- Phase 4 (manager control), part 1: the schedule engine.
--   * effective_services(date): the day's real schedule (weekly rules adjusted
--     by that date's closed / hours / capacity overrides). One source of truth
--     for the capacity check, the public form and the admin calendar.
--   * check_capacity now also enforces opening hours + slot grid ('closed')
--     and manager stop-sell ('stopped').
--   * public RPCs replace direct public reads of the configuration tables.
--   * integrity constraints for what the admin UI will write.

-- ---- date_overrides: new kind + integrity ---------------------------------
alter table date_overrides drop constraint date_overrides_kind_check;
alter table date_overrides add constraint date_overrides_kind_check
  check (kind in ('closed', 'hours', 'capacity', 'stop_sell'));

alter table date_overrides add constraint date_overrides_shape_check check (
  case kind
    when 'closed' then true
    when 'hours' then first_seating is not null and last_seating is not null
    when 'stop_sell' then first_seating is not null and last_seating is not null
    when 'capacity' then max_covers is not null or pacing_max_covers is not null
    else false
  end);
alter table date_overrides add constraint date_overrides_times_check check (
  (first_seating is null or first_seating ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
  and (last_seating is null or last_seating ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
  and (first_seating is null or last_seating is null or first_seating <= last_seating));
alter table date_overrides add constraint date_overrides_numbers_check check (
  (max_covers is null or max_covers >= 0) and (pacing_max_covers is null or pacing_max_covers >= 0));

-- One override per (date, service, kind); several stop-sell ranges per date are fine.
create unique index if not exists date_overrides_unique_target
  on date_overrides (date, coalesce(service, ''), kind)
  where kind <> 'stop_sell';

-- ---- other tables: integrity for the admin forms ---------------------------
alter table service_rules add constraint service_rules_times_check check (
  first_seating ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and last_seating ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
  and first_seating <= last_seating);
alter table service_rules add constraint service_rules_numbers_check check (
  slot_minutes between 5 and 240 and max_covers >= 0 and pacing_max_covers >= 0 and max_large_parties >= 0);

alter table capacity_blocks add constraint capacity_blocks_times_check check (
  start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and end_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
  and start_time < end_time);

alter table settings add constraint settings_ranges_check check (
  booking_horizon_days between 1 and 365 and cutoff_minutes between 0 and 10080
  and max_party_size_online between 1 and 50 and large_party_threshold between 2 and 50
  and pending_hold_hours between 1 and 168 and response_sla_hours between 1 and 168
  and overbook_pct between 0 and 50);

create or replace function settings_validate_timezone() returns trigger
language plpgsql set search_path = public, pg_catalog as $$
begin
  if not exists (select 1 from pg_timezone_names where name = new.timezone) then
    raise exception 'Unknown timezone: %', new.timezone;
  end if;
  return new;
end $$;
create trigger settings_timezone_check before insert or update of timezone on settings
  for each row execute function settings_validate_timezone();

-- ---- effective_services ---------------------------------------------------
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
  select o.service, o.first_seating, o.last_seating, 30,
         coalesce(c.max_covers, o.max_covers), coalesce(c.pacing_max_covers, o.pacing_max_covers), null::int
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

-- ---- public RPCs (only what guests need) ----------------------------------
create or replace function get_public_schedule(p_date date)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'services', coalesce((
      select jsonb_agg(jsonb_build_object(
               'service', e.service, 'first_seating', e.first_seating,
               'last_seating', e.last_seating, 'slot_minutes', e.slot_minutes)
             order by e.first_seating)
        from effective_services(p_date) e), '[]'::jsonb),
    'note', (
      select o.public_note from date_overrides o
       where o.date = p_date and o.kind in ('closed', 'hours') and nullif(trim(o.public_note), '') is not null
       order by (o.kind = 'closed') desc, o.service nulls first
       limit 1))
$$;

create or replace function get_public_settings()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object('response_sla_hours', response_sla_hours, 'max_party_size_online', max_party_size_online)
    from settings limit 1
$$;

-- ---- check_capacity: use the effective schedule ---------------------------
-- Identical to the previous version except: the service is found through
-- effective_services(); no matching service or an off-grid time returns
-- 'closed'; manager stop-sell returns 'stopped'; the separate capacity-override
-- lookup is gone (effective_services already applies it).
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
   order by e.first_seating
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
  'NULL = the party fits. Reason codes: invalid_input, party_too_large, too_soon, too_far, closed (outside the effective schedule or off the slot grid), stopped (manager stop-sell), full, pacing, large_parties. Staff inserts made directly into reservations bypass this and the advisory lock (accepted).';

-- ---- stop public reads of the configuration tables ------------------------
drop policy "public_read" on service_rules;
drop policy "public_read" on date_overrides;
drop policy "public_read" on settings;
drop policy "public_read" on turn_times;

-- ---- privileges -----------------------------------------------------------
revoke all on function effective_services(date) from public, anon;
grant execute on function effective_services(date) to authenticated, service_role;
revoke all on function get_public_schedule(date) from public;
revoke all on function get_public_settings() from public;
grant execute on function get_public_schedule(date) to anon, authenticated, service_role;
grant execute on function get_public_settings() to anon, authenticated, service_role;
