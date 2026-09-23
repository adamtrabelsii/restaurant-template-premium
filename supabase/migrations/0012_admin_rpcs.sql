-- supabase/migrations/0012_admin_rpcs.sql
-- Phase 4, part 2: RPCs used only by the admin panel (authenticated).

-- One row per day: is the restaurant open, its capacity, the busiest moment's
-- seated covers ("peak"), total covers held, open pending requests, and whether
-- the day has any override/block. Range is capped at 63 days (p_from + 62, inclusive).
create or replace function admin_month_overview(p_from date, p_to date)
returns table(day date, is_open boolean, capacity int, peak_covers int, booked_covers int,
              request_count int, overridden boolean)
language sql
stable
security definer
set search_path = public
as $$
  select d.day::date,
         exists (select 1 from effective_services(d.day::date)),
         (select max(e.max_covers) from effective_services(d.day::date) e),
         coalesce((
           select max(load.occupied) from (
             select (select coalesce(sum(r.guests), 0) from reservations r
                      where r.date = d.day::date
                        and reservation_holds_seats(r.status, r.created_at)
                        and hhmm_to_min(r.time) <= g
                        and g < hhmm_to_min(r.time) + turn_minutes(r.guests))::int as occupied
               from generate_series(0, 1410, 30) g) load), 0),
         coalesce((select sum(r.guests) from reservations r
                    where r.date = d.day::date and reservation_holds_seats(r.status, r.created_at)), 0)::int,
         (select count(*) from reservations r
           where r.date = d.day::date and r.status = 'pending' and reservation_holds_seats(r.status, r.created_at))::int,
         (exists (select 1 from date_overrides o where o.date = d.day::date)
          or exists (select 1 from capacity_blocks b where b.date = d.day::date))
    from generate_series(p_from::timestamp, least(p_to, p_from + 62)::timestamp, interval '1 day') as d(day)
$$;

-- Replace all turn-time bands in one transaction. Bands must be whole numbers,
-- start at party size >= 1, not end before they start, take 15-480 minutes and
-- not overlap.
create or replace function admin_replace_turn_times(p_bands jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  b jsonb;
  prev_max int := 0;
  cnt int := 0;
begin
  if p_bands is null or jsonb_typeof(p_bands) <> 'array' or jsonb_array_length(p_bands) = 0 then
    raise exception 'invalid_turn_times' using errcode = 'P0001';
  end if;
  -- Pass 1: every element is an object of three whole numbers (before any cast,
  -- so malformed input gives our error code and not a raw cast error).
  for b in select value from jsonb_array_elements(p_bands) loop
    if jsonb_typeof(b) <> 'object'
       or (b ->> 'min_guests') is null or (b ->> 'max_guests') is null or (b ->> 'minutes') is null
       or (b ->> 'min_guests') !~ '^[0-9]{1,6}$' or (b ->> 'max_guests') !~ '^[0-9]{1,6}$' or (b ->> 'minutes') !~ '^[0-9]{1,6}$' then
      raise exception 'invalid_turn_times' using errcode = 'P0001';
    end if;
  end loop;
  -- Pass 2: ranges and overlaps, in party-size order.
  for b in select value from jsonb_array_elements(p_bands) order by (value ->> 'min_guests')::int loop
    if (b ->> 'min_guests')::int < 1 or (b ->> 'max_guests')::int < (b ->> 'min_guests')::int
       or (b ->> 'minutes')::int not between 15 and 480
       or (b ->> 'min_guests')::int <= prev_max then
      raise exception 'invalid_turn_times' using errcode = 'P0001';
    end if;
    prev_max := (b ->> 'max_guests')::int;
    cnt := cnt + 1;
  end loop;

  delete from turn_times where true;
  insert into turn_times (min_guests, max_guests, minutes)
    select (v ->> 'min_guests')::int, (v ->> 'max_guests')::int, (v ->> 'minutes')::int
      from jsonb_array_elements(p_bands) v;
end;
$$;

revoke all on function admin_month_overview(date, date) from public, anon;
revoke all on function admin_replace_turn_times(jsonb) from public, anon;
grant execute on function admin_month_overview(date, date) to authenticated, service_role;
grant execute on function admin_replace_turn_times(jsonb) to authenticated, service_role;
