-- supabase/migrations/0006_availability_capacity_hardening.sql
--
-- Hardening of the 0005 capacity engine after code review. 0005 is already
-- applied and immutable, so every fix lives here.
--   1. check_capacity rejects malformed input instead of reporting "available".
--   2. reservations.guests must be positive.
--   3. Index on reservations(date) for the per-date capacity scans.
--   4. Pin search_path on the helper functions.
--   5. get_availability no longer reveals internal limits (pacing /
--      large_parties are reported publicly as 'full').
--   6. Document the contract of check_capacity / request_reservation.

-- 2. Lower bound on guests.
alter table reservations add constraint reservations_guests_positive check (guests > 0);

-- 3. Index.
create index if not exists reservations_date_idx on reservations (date);

-- 4. Immutable search_path on helpers.
alter function hhmm_to_min(text) set search_path = public;
alter function turn_minutes(int) set search_path = public;

-- 1. check_capacity with input guard (body otherwise identical to 0005).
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
       and r.status in ('pending', 'confirmed', 'seated')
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
       and r.status in ('pending', 'confirmed', 'seated')
       and hhmm_to_min(r.time) = t_min;
    if arriving + p_guests > pacing then return 'pacing'; end if;
  end if;

  -- Large parties per service (stand-in for "I only own two big tables").
  if p_guests >= s.large_party_threshold and rule.max_large_parties is not null then
    select count(*) into large_count
      from reservations r
     where r.date = p_date
       and r.status in ('pending', 'confirmed', 'seated')
       and r.guests >= s.large_party_threshold
       and hhmm_to_min(r.time) between hhmm_to_min(rule.first_seating) and hhmm_to_min(rule.last_seating);
    if large_count + 1 > rule.max_large_parties then return 'large_parties'; end if;
  end if;

  return null;
end;
$$;

-- 5. get_availability: collapse internal-limit reasons to 'full' publicly.
create or replace function get_availability(p_date date, p_guests int, p_slots text[])
returns table(slot text, available boolean, reason text)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_slot text;
  v_reason text;
begin
  if coalesce(array_length(p_slots, 1), 0) > 60 then
    raise exception 'too_many_slots';
  end if;
  foreach v_slot in array coalesce(p_slots, array[]::text[]) loop
    v_reason := check_capacity(p_date, v_slot, p_guests);
    slot := v_slot;
    available := v_reason is null;
    reason := case when v_reason in ('pacing','large_parties') then 'full' else v_reason end;
    return next;
  end loop;
end;
$$;

-- 6. Documentation.
comment on function check_capacity(date, text, int) is
  'Returns NULL if a party can be seated, else a reason code: invalid_input, party_too_large, too_soon, too_far, full, pacing, large_parties. Open-hours enforcement is the CALLER''s job: when no service_rules row matches the time this returns NULL, meaning "no enforcement". Admin/staff inserts made directly into reservations bypass the advisory lock; they are counted by later checks, but a staff insert racing a public request can overbook by one party, which is accepted.';

comment on function request_reservation(date, text, int, text, text, text, text, text) is
  'Server-only booking entry point: takes a per-date advisory lock, re-checks check_capacity, inserts a pending reservation, or raises with the reason code as message (invalid_input, party_too_large, too_soon, too_far, full, pacing, large_parties). Open-hours enforcement is the CALLER''s job (check_capacity returns NULL = no enforcement when no service_rules row matches the time). Admin/staff inserts made directly into reservations bypass the advisory lock; they are counted by later checks, but a staff insert racing a public request can overbook by one party, which is accepted.';
