-- supabase/tests/availability_capacity.sql
--
-- Run against the live project via the Supabase SQL editor / MCP execute_sql.
-- Creates its own fixtures inside one transaction and ALWAYS aborts at the
-- end, so nothing persists. Success is reported as an exception whose
-- message starts with 'PASS'; a broken assertion raises a message starting
-- with 'FAIL'. Assumes the seeded defaults: dinner Tue-Sat 19:00-22:00,
-- 30-min slots, max_covers 40, pacing 12, max_large_parties 2, large-party
-- threshold 7, max online party 10, cutoff 120 min, horizon 60 days,
-- overbook 0%, turn times 1-2:90, 3-4:105, 5-6:120, 7+:150.

do $$
declare
  d date;
  res text;
  n int := 0;
  err text;
  rows_json jsonb;
  rid uuid;
begin
  -- A Wednesday 7-60 days out with no real reservations on it.
  d := ((now() at time zone (select timezone from settings limit 1))::date) + 7;
  while extract(dow from d) <> 3 or exists (select 1 from reservations where date = d) loop
    d := d + 1;
  end loop;

  -- 1. Empty day: a party of 2 at 20:00 fits.
  res := check_capacity(d, '20:00', 2); n := n + 1;
  if res is not null then raise exception 'FAIL 1 empty day: got %', res; end if;

  -- 2. Party larger than max_party_size_online.
  res := check_capacity(d, '20:00', 11); n := n + 1;
  if res is distinct from 'party_too_large' then raise exception 'FAIL 2 party_too_large: got %', coalesce(res,'null'); end if;

  -- 3. In the past -> too_soon. Beyond horizon -> too_far.
  res := check_capacity(d - 400, '20:00', 2); n := n + 1;
  if res is distinct from 'too_soon' then raise exception 'FAIL 3a too_soon: got %', coalesce(res,'null'); end if;
  res := check_capacity(d + 400, '20:00', 2); n := n + 1;
  if res is distinct from 'too_far' then raise exception 'FAIL 3b too_far: got %', coalesce(res,'null'); end if;

  -- 4. Seat cap: six parties of 6 at 19:00 = 36 covers (each occupies 120 min).
  insert into reservations (date, time, guests, name, phone, status)
  select d, '19:00', 6, 'SQLTEST', '000', 'confirmed' from generate_series(1, 6);
  -- 36 + 4 = 40 == cap -> allowed; 36 + 5 = 41 -> full.
  res := check_capacity(d, '20:00', 4); n := n + 1;
  if res is not null then raise exception 'FAIL 4a exactly at cap should fit: got %', res; end if;
  res := check_capacity(d, '20:00', 5); n := n + 1;
  if res is distinct from 'full' then raise exception 'FAIL 4b over cap: got %', coalesce(res,'null'); end if;

  -- 5. Turn time frees seats: the 19:00 parties leave at 21:00.
  res := check_capacity(d, '21:00', 2); n := n + 1;
  if res is not null then raise exception 'FAIL 5 seats free after turn time: got %', res; end if;

  -- 6. Look-ahead: a big party arriving at 21:00 blocks a 20:30 booking whose
  --    window overlaps it even though 20:30 itself has room.
  delete from reservations where name = 'SQLTEST';
  insert into reservations (date, time, guests, name, phone, status)
  values (d, '21:00', 38, 'SQLTEST', '000', 'confirmed');
  res := check_capacity(d, '20:30', 4); n := n + 1;
  if res is distinct from 'full' then raise exception 'FAIL 6 look-ahead: got %', coalesce(res,'null'); end if;

  -- 7. Pacing: 12 guests already arriving at 20:00 -> 20:00 is at the pacing
  --    limit; 20:30 is not.
  delete from reservations where name = 'SQLTEST';
  insert into reservations (date, time, guests, name, phone, status)
  values (d, '20:00', 6, 'SQLTEST', '000', 'pending'), (d, '20:00', 6, 'SQLTEST', '000', 'pending');
  res := check_capacity(d, '20:00', 2); n := n + 1;
  if res is distinct from 'pacing' then raise exception 'FAIL 7a pacing: got %', coalesce(res,'null'); end if;
  res := check_capacity(d, '20:30', 2); n := n + 1;
  if res is not null then raise exception 'FAIL 7b other slot unaffected: got %', res; end if;

  -- 8. Large parties: two parties of 8 already -> a third large party is
  --    refused; a party of 6 is not.
  delete from reservations where name = 'SQLTEST';
  insert into reservations (date, time, guests, name, phone, status)
  values (d, '19:00', 8, 'SQLTEST', '000', 'confirmed'), (d, '21:00', 8, 'SQLTEST', '000', 'confirmed');
  res := check_capacity(d, '20:00', 7); n := n + 1;
  if res is distinct from 'large_parties' then raise exception 'FAIL 8a large_parties: got %', coalesce(res,'null'); end if;
  res := check_capacity(d, '20:00', 6); n := n + 1;
  if res is not null then raise exception 'FAIL 8b small party ok: got %', res; end if;

  -- 9. Cancelled / declined-style statuses do not hold seats.
  delete from reservations where name = 'SQLTEST';
  insert into reservations (date, time, guests, name, phone, status)
  select d, '19:00', 6, 'SQLTEST', '000', 'cancelled' from generate_series(1, 6);
  res := check_capacity(d, '20:00', 5); n := n + 1;
  if res is not null then raise exception 'FAIL 9 cancelled holds no seats: got %', res; end if;

  -- 10. Manual capacity block reduces effective capacity.
  delete from reservations where name = 'SQLTEST';
  insert into capacity_blocks (date, start_time, end_time, covers_blocked, reason)
  values (d, '19:00', '22:00', 33, 'SQLTEST');
  res := check_capacity(d, '20:00', 8); n := n + 1;   -- 33 + 8 = 41 > 40
  if res is distinct from 'full' then raise exception 'FAIL 10a block reduces capacity: got %', coalesce(res,'null'); end if;
  res := check_capacity(d, '20:00', 6); n := n + 1;   -- 33 + 6 = 39
  if res is not null then raise exception 'FAIL 10b under block fits: got %', res; end if;
  delete from capacity_blocks where reason = 'SQLTEST';

  -- 11. Date override can lower max_covers for one date.
  insert into date_overrides (date, kind, max_covers) values (d, 'capacity', 10);
  insert into reservations (date, time, guests, name, phone, status)
  values (d, '19:00', 6, 'SQLTEST', '000', 'confirmed');
  res := check_capacity(d, '19:30', 6); n := n + 1;   -- 6 + 6 = 12 > 10
  if res is distinct from 'full' then raise exception 'FAIL 11 date override cap: got %', coalesce(res,'null'); end if;
  delete from reservations where name = 'SQLTEST';
  delete from date_overrides where date = d and kind = 'capacity';

  -- 12. get_availability returns one row per requested slot.
  insert into reservations (date, time, guests, name, phone, status)
  select d, '19:00', 6, 'SQLTEST', '000', 'confirmed' from generate_series(1, 6);
  select jsonb_agg(to_jsonb(g) order by g.slot) into rows_json
    from get_availability(d, 5, array['19:00','20:00','21:30']) g;
  n := n + 1;
  if jsonb_array_length(rows_json) <> 3
     or (rows_json -> 0 ->> 'available') <> 'false' or (rows_json -> 0 ->> 'reason') <> 'full'
     or (rows_json -> 1 ->> 'available') <> 'false'
     or (rows_json -> 2 ->> 'available') <> 'true' then
    raise exception 'FAIL 12 get_availability: got %', rows_json;
  end if;
  delete from reservations where name = 'SQLTEST';

  -- 13. request_reservation inserts, and refuses to overbook.
  insert into date_overrides (date, kind, max_covers) values (d, 'capacity', 10);
  rid := request_reservation(d, '19:00', 6, 'SQLTEST', null, '000', null, 'en'); n := n + 1;
  if rid is null then raise exception 'FAIL 13a request_reservation returned no id'; end if;
  begin
    perform request_reservation(d, '19:30', 6, 'SQLTEST', null, '000', null, 'en');
    raise exception 'FAIL 13b second request should have been refused';
  exception when others then
    get stacked diagnostics err = message_text;
    if err <> 'full' then raise exception 'FAIL 13b expected full, got %', err; end if;
  end;
  n := n + 1;
  if (select count(*) from reservations where name = 'SQLTEST') <> 1 then
    raise exception 'FAIL 13c exactly one row should exist';
  end if;
  if (select status from reservations where id = rid) <> 'pending' then
    raise exception 'FAIL 13d new bookings start pending';
  end if;
  n := n + 1;

  -- 14. Privileges: the public site may read availability, never write, and
  --     never call the internal check directly.
  n := n + 1;
  if has_function_privilege('anon', 'get_availability(date,int,text[])', 'execute') is not true then
    raise exception 'FAIL 14a anon should execute get_availability'; end if;
  if has_function_privilege('anon', 'request_reservation(date,text,int,text,text,text,text,text)', 'execute') then
    raise exception 'FAIL 14b anon must not execute request_reservation'; end if;
  if has_function_privilege('authenticated', 'request_reservation(date,text,int,text,text,text,text,text)', 'execute') then
    raise exception 'FAIL 14c authenticated must not execute request_reservation'; end if;
  if has_function_privilege('anon', 'check_capacity(date,text,int)', 'execute') then
    raise exception 'FAIL 14d anon must not execute check_capacity'; end if;
  if has_function_privilege('service_role', 'request_reservation(date,text,int,text,text,text,text,text)', 'execute') is not true then
    raise exception 'FAIL 14e service_role should execute request_reservation'; end if;

  -- 15. Input guards: bad input is refused, never reported as available.
  delete from reservations where name = 'SQLTEST';
  delete from date_overrides where date = d and kind = 'capacity';
  res := check_capacity(d, '20:00', 0); n := n + 1;
  if res is distinct from 'invalid_input' then raise exception 'FAIL 15a guests 0: got %', coalesce(res,'null'); end if;
  res := check_capacity(d, '20:00', -3); n := n + 1;
  if res is distinct from 'invalid_input' then raise exception 'FAIL 15b guests -3: got %', coalesce(res,'null'); end if;
  res := check_capacity(d, '20:00', null); n := n + 1;
  if res is distinct from 'invalid_input' then raise exception 'FAIL 15c guests null: got %', coalesce(res,'null'); end if;
  res := check_capacity(null, '20:00', 2); n := n + 1;
  if res is distinct from 'invalid_input' then raise exception 'FAIL 15d date null: got %', coalesce(res,'null'); end if;
  res := check_capacity(d, 'abc', 2); n := n + 1;
  if res is distinct from 'invalid_input' then raise exception 'FAIL 15e time abc: got %', coalesce(res,'null'); end if;
  res := check_capacity(d, '25:99', 2); n := n + 1;
  if res is distinct from 'invalid_input' then raise exception 'FAIL 15f time 25:99: got %', coalesce(res,'null'); end if;
  res := check_capacity(d, '20:00:30', 2); n := n + 1;
  if res is not null then raise exception 'FAIL 15g seconds accepted: got %', res; end if;

  -- 16. request_reservation refuses bad input and inserts nothing.
  begin
    perform request_reservation(d, '20:00', 0, 'SQLTEST', null, '000', null, 'en');
    raise exception 'FAIL 16a should have been refused';
  exception when others then
    get stacked diagnostics err = message_text;
    if err <> 'invalid_input' then raise exception 'FAIL 16a expected invalid_input, got %', err; end if;
  end;
  n := n + 1;
  if (select count(*) from reservations where name = 'SQLTEST') <> 0 then
    raise exception 'FAIL 16b nothing should be inserted';
  end if;
  n := n + 1;

  -- 17. Public output collapses pacing / large_parties to 'full'.
  insert into reservations (date, time, guests, name, phone, status)
  values (d, '20:00', 6, 'SQLTEST', '000', 'pending'), (d, '20:00', 6, 'SQLTEST', '000', 'pending');
  res := check_capacity(d, '20:00', 2); n := n + 1;
  if res is distinct from 'pacing' then raise exception 'FAIL 17a internal pacing: got %', coalesce(res,'null'); end if;
  select reason into res from get_availability(d, 2, array['20:00']); n := n + 1;
  if res is distinct from 'full' then raise exception 'FAIL 17b public pacing should be full: got %', coalesce(res,'null'); end if;
  delete from reservations where name = 'SQLTEST';
  insert into reservations (date, time, guests, name, phone, status)
  values (d, '19:00', 8, 'SQLTEST', '000', 'confirmed'), (d, '21:00', 8, 'SQLTEST', '000', 'confirmed');
  res := check_capacity(d, '20:00', 7); n := n + 1;
  if res is distinct from 'large_parties' then raise exception 'FAIL 17c internal large_parties: got %', coalesce(res,'null'); end if;
  select reason into res from get_availability(d, 7, array['20:00']); n := n + 1;
  if res is distinct from 'full' then raise exception 'FAIL 17d public large_parties should be full: got %', coalesce(res,'null'); end if;
  delete from reservations where name = 'SQLTEST';

  -- 18. Table constraint: guests must be positive.
  begin
    insert into reservations (date, time, guests, name, phone, status)
    values (d, '20:00', 0, 'SQLTEST', '000', 'pending');
    raise exception 'FAIL 18 guests = 0 should violate check';
  exception when check_violation then
    n := n + 1;
  end;

  -- 19. Index on reservations(date).
  n := n + 1;
  if not exists (select 1 from pg_indexes where tablename = 'reservations' and indexname = 'reservations_date_idx') then
    raise exception 'FAIL 19 reservations_date_idx missing';
  end if;

  raise exception 'PASS: % assertions', n;
end $$;
