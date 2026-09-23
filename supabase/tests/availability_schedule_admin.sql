-- supabase/tests/availability_schedule_admin.sql
-- Run via execute_sql. Always ends by raising an exception:
--   'PASS: n assertions' or 'FAIL ...' naming the assertion.
-- Assumes seeded schedule (Sun lunch 13:00-15:30, Tue-Sat dinner 19:00-22:00,
-- 30-min slots, 40 covers, pacing 12, 2 large parties), turn times 90/105/120/150.

do $$
declare
  d date;        -- a free Wednesday 7-60 days out
  mon date;      -- a free Monday 7-60 days out
  n int := 0;
  res text;
  j jsonb;
  cnt int;
  err text;
  tz text := (select timezone from settings limit 1);
  today date := (now() at time zone (select timezone from settings limit 1))::date;
begin
  d := today + 7;
  while extract(dow from d) <> 3 or exists (select 1 from reservations where date = d) or exists (select 1 from date_overrides where date = d) loop d := d + 1; end loop;
  mon := today + 7;
  while extract(dow from mon) <> 1 or exists (select 1 from reservations where date = mon) or exists (select 1 from date_overrides where date = mon) loop mon := mon + 1; end loop;

  -- 1. Baseline effective schedule.
  select count(*) into cnt from effective_services(d); n := n + 1;
  if cnt <> 1 then raise exception 'FAIL 1a Wednesday should have 1 service, got %', cnt; end if;
  if (select first_seating || '-' || last_seating || '/' || max_covers from effective_services(d)) <> '19:00-22:00/40' then
    raise exception 'FAIL 1b Wednesday dinner window/caps wrong'; end if;
  n := n + 1;
  select count(*) into cnt from effective_services(mon); n := n + 1;
  if cnt <> 0 then raise exception 'FAIL 1c Monday should be closed, got % services', cnt; end if;

  -- 2. Closed overrides: all services, and one service of two.
  insert into service_rules (weekday, service, first_seating, last_seating, slot_minutes, max_covers, pacing_max_covers, max_large_parties)
    values (3, 'lunch', '12:00', '14:00', 30, 20, 6, 1);
  select count(*) into cnt from effective_services(d); n := n + 1;
  if cnt <> 2 then raise exception 'FAIL 2a two services expected, got %', cnt; end if;
  insert into date_overrides (date, service, kind) values (d, 'dinner', 'closed');
  select count(*) into cnt from effective_services(d) where service = 'lunch'; n := n + 1;
  if cnt <> 1 or (select count(*) from effective_services(d)) <> 1 then raise exception 'FAIL 2b closing dinner must leave lunch only'; end if;
  delete from date_overrides where date = d;
  insert into date_overrides (date, service, kind) values (d, null, 'closed');
  select count(*) into cnt from effective_services(d); n := n + 1;
  if cnt <> 0 then raise exception 'FAIL 2c closing all services must leave none, got %', cnt; end if;
  delete from date_overrides where date = d;
  delete from service_rules where weekday = 3 and service = 'lunch';

  -- 3. Hours override replaces the window (and keeps the rule's capacity).
  insert into date_overrides (date, service, kind, first_seating, last_seating) values (d, null, 'hours', '21:00', '23:30');
  if (select first_seating || '-' || last_seating || '/' || max_covers from effective_services(d)) <> '21:00-23:30/40' then
    raise exception 'FAIL 3 hours override window/caps'; end if;
  n := n + 1;
  delete from date_overrides where date = d;

  -- 4. Special opening on a normally closed day needs a named service; a null-service hours override there is ignored.
  insert into date_overrides (date, service, kind, first_seating, last_seating) values (mon, null, 'hours', '19:00', '21:00');
  select count(*) into cnt from effective_services(mon); n := n + 1;
  if cnt <> 0 then raise exception 'FAIL 4a null-service hours on a closed day must be ignored, got %', cnt; end if;
  delete from date_overrides where date = mon;
  insert into date_overrides (date, service, kind, first_seating, last_seating, max_covers, pacing_max_covers)
    values (mon, 'dinner', 'hours', '19:00', '21:00', 10, 4);
  if (select first_seating || '-' || last_seating || '/' || max_covers || '/' || pacing_max_covers from effective_services(mon)) <> '19:00-21:00/10/4' then
    raise exception 'FAIL 4b special opening'; end if;
  n := n + 1;
  -- capacity is enforced on it: 10 seats, so 11 is refused (party_too_large is 10) -> use 2 x 6.
  insert into reservations (date, time, guests, name, phone, status) values (mon, '19:00', 6, 'SQLTEST', '000', 'confirmed');
  res := check_capacity(mon, '19:30', 6); n := n + 1;
  if res is distinct from 'full' then raise exception 'FAIL 4c special opening capacity: got %', coalesce(res,'null'); end if;
  delete from reservations where name = 'SQLTEST';
  delete from date_overrides where date = mon;

  -- 5. Capacity override precedence: capacity beats hours caps; service-specific beats all-services.
  insert into date_overrides (date, service, kind, first_seating, last_seating, max_covers) values (d, null, 'hours', '19:00', '22:00', 30);
  insert into date_overrides (date, service, kind, max_covers) values (d, null, 'capacity', 20);
  insert into date_overrides (date, service, kind, max_covers) values (d, 'dinner', 'capacity', 12);
  if (select max_covers from effective_services(d)) <> 12 then raise exception 'FAIL 5 precedence: got %', (select max_covers from effective_services(d)); end if;
  n := n + 1;
  delete from date_overrides where date = d;

  -- 6. get_public_schedule: services without capacity numbers, note prefers the closed note.
  j := get_public_schedule(d); n := n + 1;
  if jsonb_array_length(j -> 'services') <> 1 or (j -> 'services' -> 0) ? 'max_covers' or (j -> 'services' -> 0) ? 'pacing_max_covers' then
    raise exception 'FAIL 6a public schedule shape: %', j; end if;
  if (j -> 'services' -> 0 ->> 'first_seating') <> '19:00' or (j ->> 'note') is not null then raise exception 'FAIL 6b public schedule content: %', j; end if;
  n := n + 1;
  insert into date_overrides (date, service, kind, public_note, internal_note) values (d, null, 'closed', 'Private event', 'secret internal');
  j := get_public_schedule(d); n := n + 1;
  if jsonb_array_length(j -> 'services') <> 0 or (j ->> 'note') <> 'Private event' or j::text like '%secret internal%' then
    raise exception 'FAIL 6c closed day note / internal note leak: %', j; end if;
  delete from date_overrides where date = d;
  j := get_public_settings(); n := n + 1;
  -- (intentional change in phase 4: 3 keys now, booking_horizon_days added)
  if (select count(*) from jsonb_object_keys(j)) <> 3 or not (j ? 'response_sla_hours') or not (j ? 'max_party_size_online') or not (j ? 'booking_horizon_days') then
    raise exception 'FAIL 6d public settings keys: %', j; end if;

  -- 7. check_capacity: closed (outside window / off grid / closed day), stopped, and unaffected capacity.
  res := check_capacity(d, '18:00', 2); n := n + 1;
  if res is distinct from 'closed' then raise exception 'FAIL 7a before opening: got %', coalesce(res,'null'); end if;
  res := check_capacity(d, '20:10', 2); n := n + 1;
  if res is distinct from 'closed' then raise exception 'FAIL 7b off the slot grid: got %', coalesce(res,'null'); end if;
  res := check_capacity(mon, '20:00', 2); n := n + 1;
  if res is distinct from 'closed' then raise exception 'FAIL 7c closed Monday: got %', coalesce(res,'null'); end if;
  insert into date_overrides (date, service, kind, first_seating, last_seating) values (d, null, 'stop_sell', '20:00', '20:30');
  insert into date_overrides (date, service, kind, first_seating, last_seating) values (d, null, 'stop_sell', '21:30', '21:30');
  res := check_capacity(d, '20:30', 2); n := n + 1;
  if res is distinct from 'stopped' then raise exception 'FAIL 7d stop-sell range: got %', coalesce(res,'null'); end if;
  res := check_capacity(d, '21:30', 2); n := n + 1;
  if res is distinct from 'stopped' then raise exception 'FAIL 7e second stop-sell row: got %', coalesce(res,'null'); end if;
  res := check_capacity(d, '19:30', 2); n := n + 1;
  if res is not null then raise exception 'FAIL 7f outside the stop-sell is bookable: got %', res; end if;
  delete from date_overrides where date = d;

  -- 8. Constraints.
  n := n + 1;
  insert into date_overrides (date, service, kind) values (d, 'dinner', 'closed');
  begin
    insert into date_overrides (date, service, kind) values (d, 'dinner', 'closed');
    raise exception 'FAIL 8a duplicate closed override accepted';
  exception when unique_violation then null; end;
  n := n + 1;
  begin
    insert into date_overrides (date, service, kind) values (d, null, 'hours');
    raise exception 'FAIL 8b hours without times accepted';
  exception when check_violation then null; end;
  n := n + 1;
  begin
    insert into date_overrides (date, service, kind) values (d, null, 'capacity');
    raise exception 'FAIL 8c capacity without numbers accepted';
  exception when check_violation then null; end;
  n := n + 1;
  begin
    insert into date_overrides (date, service, kind) values (d, null, 'bogus');
    raise exception 'FAIL 8d unknown kind accepted';
  exception when check_violation then null; end;
  n := n + 1;
  begin
    insert into date_overrides (date, service, kind, first_seating, last_seating) values (d, null, 'stop_sell', '22:00', '19:00');
    raise exception 'FAIL 8e reversed times accepted';
  exception when check_violation then null; end;
  n := n + 1;
  begin
    update settings set timezone = 'Mars/Olympus' where true;
    raise exception 'FAIL 8f bogus timezone accepted';
  exception when others then
    get stacked diagnostics err = message_text;
    if err like 'FAIL%' then raise exception '%', err; end if;
  end;
  n := n + 1;
  delete from date_overrides where date = d;

  -- 8g. Special opening without capacity numbers falls back to the normal limits.
  insert into date_overrides (date, service, kind, first_seating, last_seating) values (mon, 'dinner', 'hours', '19:00', '21:00');
  if (select max_covers || '/' || pacing_max_covers || '/' || max_large_parties from effective_services(mon)) is distinct from
     (select max(max_covers) || '/' || max(pacing_max_covers) || '/' || max(max_large_parties) from service_rules where active) then
    raise exception 'FAIL 11a special opening fallback caps: got %', (select max_covers || '/' || pacing_max_covers || '/' || coalesce(max_large_parties::text,'null') from effective_services(mon));
  end if;
  n := n + 1;
  insert into reservations (date, time, guests, name, phone, status)
    select mon, '19:00', 10, 'SQLTEST', '000', 'confirmed' from generate_series(1, 4);
  res := check_capacity(mon, '19:30', 2); n := n + 1;
  if res is distinct from 'full' then raise exception 'FAIL 11b special opening without capacity is unlimited: got %', coalesce(res,'null'); end if;
  delete from reservations where name = 'SQLTEST';
  delete from date_overrides where date = mon;

  -- 11c. Explicit max_covers on the special opening beats the fallback.
  insert into date_overrides (date, service, kind, first_seating, last_seating, max_covers) values (mon, 'dinner', 'hours', '19:00', '21:00', 10);
  if (select max_covers from effective_services(mon)) <> 10 then raise exception 'FAIL 11c explicit max_covers must win'; end if;
  n := n + 1;
  delete from date_overrides where date = mon;

  -- 11d. Special opening uses the slot length of an (inactive) rule of the same name.
  insert into service_rules (weekday, service, first_seating, last_seating, slot_minutes, max_covers, pacing_max_covers, max_large_parties, active)
    values (4, 'brunch', '10:00', '11:00', 15, 20, 6, 1, false);
  insert into date_overrides (date, service, kind, first_seating, last_seating) values (mon, 'brunch', 'hours', '10:00', '11:00');
  if (select slot_minutes from effective_services(mon)) is distinct from 15 then
    raise exception 'FAIL 11d special opening slot length: got %', (select slot_minutes from effective_services(mon)); end if;
  n := n + 1;
  delete from date_overrides where date = mon;
  delete from service_rules where weekday = 4 and service = 'brunch';

  -- 11e. Deterministic service choice on identical first_seating (alphabetical).
  insert into service_rules (weekday, service, first_seating, last_seating, slot_minutes, max_covers, pacing_max_covers, max_large_parties)
    values (3, 'aaa', '12:00', '14:00', 30, 5, 50, 5), (3, 'bbb', '12:00', '14:00', 30, 6, 50, 5);
  res := check_capacity(d, '12:00', 6); n := n + 1;
  if res is distinct from 'full' then raise exception 'FAIL 11e service choice not deterministic (aaa first): got %', coalesce(res,'null'); end if;
  delete from service_rules where weekday = 3 and service in ('aaa', 'bbb');

  -- 11f. Note length limits.
  begin
    insert into date_overrides (date, service, kind, public_note) values (d, null, 'closed', repeat('x', 301));
    raise exception 'FAIL 11f 301-char public_note accepted';
  exception when check_violation then null; end;
  n := n + 1;
  insert into date_overrides (date, service, kind, public_note) values (d, null, 'closed', repeat('x', 300));
  delete from date_overrides where date = d;
  n := n + 1;
  begin
    insert into date_overrides (date, service, kind, internal_note) values (d, null, 'closed', repeat('x', 501));
    raise exception 'FAIL 11g 501-char internal_note accepted';
  exception when check_violation then null; end;
  n := n + 1;

  -- 12. Overlapping services: every service's slot grid is honoured.
  insert into service_rules (weekday, service, first_seating, last_seating, slot_minutes, max_covers, pacing_max_covers, max_large_parties)
    values (3, 'zlunch', '18:00', '20:00', 45, 40, 12, 2);
  res := check_capacity(d, '19:00', 2); n := n + 1;
  if res is not null then raise exception 'FAIL 12a dinner grid must be honoured despite earlier lunch: got %', res; end if;
  res := check_capacity(d, '18:45', 2); n := n + 1;
  if res is not null then raise exception 'FAIL 12b lunch grid: got %', coalesce(res,'null'); end if;
  res := check_capacity(d, '19:15', 2); n := n + 1;
  if res is distinct from 'closed' then raise exception 'FAIL 12c on neither grid: got %', coalesce(res,'null'); end if;
  res := check_capacity(d, '19:30', 2); n := n + 1;
  if res is not null then raise exception 'FAIL 12d on both grids: got %', coalesce(res,'null'); end if;

  -- 12e. Offered equals bookable: 'closed' iff on no effective service's grid/window.
  declare
    tm int; hhmm text; on_grid boolean; cmp int := 0;
  begin
    for tm in select generate_series(17*60, 23*60, 5) loop
      hhmm := lpad((tm / 60)::text, 2, '0') || ':' || lpad((tm % 60)::text, 2, '0');
      select exists (
        select 1 from effective_services(d) e
         where hhmm_to_min(e.first_seating) <= tm and tm <= hhmm_to_min(e.last_seating)
           and (tm - hhmm_to_min(e.first_seating)) % greatest(coalesce(e.slot_minutes, 30), 1) = 0
      ) into on_grid;
      res := check_capacity(d, hhmm, 1);
      if (res = 'closed') = on_grid then
        raise exception 'FAIL 12e parity at %: on_grid=% result=%', hhmm, on_grid, coalesce(res,'null');
      end if;
      cmp := cmp + 1;
    end loop;
    raise notice 'parity compared % times', cmp;
    n := n + 1;
  end;
  delete from service_rules where weekday = 3 and service = 'zlunch';

  -- 9. The public can no longer read configuration tables directly.
  insert into date_overrides (date, service, kind, internal_note) values (d, null, 'closed', 'SQLTEST secret');
  if exists (select 1 from pg_policies where schemaname = 'public'
             and tablename in ('service_rules','date_overrides','settings','turn_times') and policyname = 'public_read') then
    raise exception 'FAIL 9a public_read policies must be gone'; end if;
  n := n + 1;
  set local role anon;
  select count(*) into cnt from date_overrides; if cnt <> 0 then reset role; raise exception 'FAIL 9b anon can read date_overrides (% rows)', cnt; end if;
  select count(*) into cnt from service_rules; if cnt <> 0 then reset role; raise exception 'FAIL 9c anon can read service_rules'; end if;
  select count(*) into cnt from settings; if cnt <> 0 then reset role; raise exception 'FAIL 9d anon can read settings'; end if;
  select count(*) into cnt from turn_times; if cnt <> 0 then reset role; raise exception 'FAIL 9e anon can read turn_times'; end if;
  reset role;
  n := n + 1;
  delete from date_overrides where date = d;

  -- 10. Privileges.
  n := n + 1;
  if has_function_privilege('anon', 'effective_services(date)', 'execute') then raise exception 'FAIL 10a anon must not run effective_services'; end if;
  if has_function_privilege('authenticated', 'effective_services(date)', 'execute') is not true then raise exception 'FAIL 10b authenticated needs effective_services'; end if;
  if has_function_privilege('anon', 'get_public_schedule(date)', 'execute') is not true
     or has_function_privilege('anon', 'get_public_settings()', 'execute') is not true then raise exception 'FAIL 10c anon needs the public RPCs'; end if;
  if has_function_privilege('anon', 'check_capacity(date,text,int)', 'execute') then raise exception 'FAIL 10d anon must not run check_capacity'; end if;

  raise exception 'PASS: % assertions', n;
end $$;
