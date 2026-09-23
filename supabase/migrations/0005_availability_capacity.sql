-- supabase/migrations/0005_availability_capacity.sql
--
-- Phase 2 of the availability system: capacity engine.
-- See docs/superpowers/specs/2026-09-21-reservation-availability-design.md §4.
--
-- Split of responsibilities:
--   * "Is the restaurant open at this time?" stays in JS (src/lib/schedule.js).
--   * "Is there room / is the request allowed?" lives here in check_capacity(),
--     used both to display availability (get_availability, public) and to
--     enforce it (request_reservation, server only, under a per-date lock).

-- ---------------------------------------------------------------------------
-- Manual capacity blocks (private events, function room). Table only; the
-- admin UI that writes to it arrives in Phase 4.
-- ---------------------------------------------------------------------------
create table if not exists capacity_blocks (
  id uuid primary key default gen_random_uuid(),
  date date not null,
  start_time text not null,
  end_time text not null,
  covers_blocked int not null check (covers_blocked > 0),
  reason text
);
alter table capacity_blocks enable row level security;
create policy "authenticated_full_access" on capacity_blocks
  for all to authenticated using (true) with check (true);
-- Deliberately no public read: only the SECURITY DEFINER functions below read it.

-- ---------------------------------------------------------------------------
-- Template capacity defaults (placeholders until the client's real numbers
-- are known; see design doc §11). Phase 1 seeded these as 999 = unlimited.
-- ---------------------------------------------------------------------------
update service_rules
   set max_covers = 40, pacing_max_covers = 12, max_large_parties = 2
 where max_covers = 999 and pacing_max_covers = 999 and max_large_parties = 999;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
create or replace function hhmm_to_min(p_time text) returns int
language sql immutable as $$
  select split_part(p_time, ':', 1)::int * 60 + split_part(p_time, ':', 2)::int
$$;

-- Minutes a party occupies its seats. Falls back to 120 if no band matches.
create or replace function turn_minutes(p_guests int) returns int
language sql stable as $$
  select coalesce(
    (select minutes from turn_times
      where p_guests between min_guests and max_guests
      order by min_guests limit 1),
    120)
$$;

-- ---------------------------------------------------------------------------
-- check_capacity: returns NULL if a party of p_guests can be seated at
-- p_date/p_time, otherwise a reason code:
--   party_too_large | too_soon | too_far | full | pacing | large_parties
-- Counts reservations with status pending/confirmed/seated (pending requests
-- HOLD seats, design doc §5) plus manual capacity blocks.
-- Volatile on purpose: request_reservation calls it after taking the lock and
-- it must see everything committed before the lock was granted.
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- get_availability: what the public booking form calls. Takes the slots the
-- client already computed from the (public) schedule and reports, per slot,
-- whether a party of p_guests can be seated. Read-only. Returns aggregates
-- only, never guest rows.
-- ---------------------------------------------------------------------------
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
    reason := v_reason;
    return next;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- request_reservation: the ONLY way the public site creates a booking.
-- Serialises per date with an advisory lock so two guests can never both take
-- the last seats: lock -> re-check -> insert, in one transaction. New bookings
-- start 'pending' (manager approval, design doc §5).
-- Raises an exception whose message is the reason code when it doesn't fit.
-- ---------------------------------------------------------------------------
create or replace function request_reservation(
  p_date date, p_time text, p_guests int,
  p_name text, p_email text, p_phone text, p_notes text, p_locale text
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reason text;
  v_id uuid;
begin
  perform pg_advisory_xact_lock(hashtext(p_date::text));
  v_reason := check_capacity(p_date, p_time, p_guests);
  if v_reason is not null then
    raise exception '%', v_reason using errcode = 'P0001';
  end if;
  insert into reservations (date, time, guests, name, email, phone, notes, locale, status)
  values (p_date, p_time, p_guests, p_name, p_email, p_phone, p_notes, p_locale, 'pending')
  returning id into v_id;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Privileges. Supabase grants EXECUTE on new public functions to anon,
-- authenticated and service_role by default, so revoke explicitly.
-- ---------------------------------------------------------------------------
revoke all on function hhmm_to_min(text) from public, anon, authenticated;
revoke all on function turn_minutes(int) from public, anon, authenticated;
revoke all on function check_capacity(date, text, int) from public, anon, authenticated;
revoke all on function request_reservation(date, text, int, text, text, text, text, text) from public, anon, authenticated;
revoke all on function get_availability(date, int, text[]) from public;

grant execute on function get_availability(date, int, text[]) to anon, authenticated, service_role;
grant execute on function request_reservation(date, text, int, text, text, text, text, text) to service_role;
