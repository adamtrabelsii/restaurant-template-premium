-- supabase/tests/availability_approval.sql
-- Run via execute_sql. Always ends by raising an exception:
--   'PASS: n assertions'  -> everything held
--   'FAIL ...'            -> names the broken assertion
-- Assumes the seeded defaults (dinner 19:00-22:00, 40 covers, pacing 12,
-- max 2 large parties, pending_hold_hours 24, max_pending_per_phone 3).

do $$
declare
  d date;
  res text;
  n int := 0;
  err text;
  rid uuid;
  rid2 uuid;
  rr reservations;
  cnt int;
  old_ts timestamptz := now() - interval '25 hours';
begin
  d := ((now() at time zone (select timezone from settings limit 1))::date) + 7;
  while extract(dow from d) <> 3 or exists (select 1 from reservations where date = d) loop
    d := d + 1;
  end loop;

  -- 1. Lapsed pending rows stop holding seats; old confirmed rows still do.
  insert into reservations (date, time, guests, name, phone, status, created_at)
  select d, '19:00', 6, 'SQLTEST', '000', 'pending', old_ts from generate_series(1, 6);
  res := check_capacity(d, '20:00', 5); n := n + 1;
  if res is not null then raise exception 'FAIL 1a lapsed pending must not hold seats: got %', res; end if;
  delete from reservations where name = 'SQLTEST';
  insert into reservations (date, time, guests, name, phone, status, created_at)
  select d, '19:00', 6, 'SQLTEST', '000', 'confirmed', old_ts from generate_series(1, 6);
  res := check_capacity(d, '20:00', 5); n := n + 1;
  if res is distinct from 'full' then raise exception 'FAIL 1b old confirmed still holds seats: got %', coalesce(res,'null'); end if;
  delete from reservations where name = 'SQLTEST';
  -- a fresh pending row does hold seats
  insert into reservations (date, time, guests, name, phone, status)
  select d, '19:00', 6, 'SQLTEST', '000', 'pending' from generate_series(1, 6);
  res := check_capacity(d, '20:00', 5); n := n + 1;
  if res is distinct from 'full' then raise exception 'FAIL 1c fresh pending holds seats: got %', coalesce(res,'null'); end if;
  delete from reservations where name = 'SQLTEST';

  -- 2. New statuses allowed, unknown status rejected.
  insert into reservations (date, time, guests, name, phone, status)
  values (d, '19:00', 2, 'SQLTEST', '000', 'declined'), (d, '19:00', 2, 'SQLTEST', '000', 'expired'),
         (d, '19:00', 2, 'SQLTEST', '000', 'completed');
  n := n + 1;
  begin
    insert into reservations (date, time, guests, name, phone, status) values (d, '19:00', 2, 'SQLTEST', '000', 'bogus');
    raise exception 'FAIL 2 bogus status accepted';
  exception when check_violation then null;
  end;
  n := n + 1;
  delete from reservations where name = 'SQLTEST';

  -- 3. Per-phone cap: 3 open pending requests allowed, the 4th refused
  --    (formatting of the phone number does not matter); another phone is fine.
  perform request_reservation(d, '19:00', 2, 'SQLTEST', null, '+34 600 000 111', null, 'en');
  perform request_reservation(d, '19:30', 2, 'SQLTEST', null, '+34600000111', null, 'en');
  perform request_reservation(d, '20:00', 2, 'SQLTEST', null, '+34-600-000-111', null, 'en');
  n := n + 1;
  begin
    perform request_reservation(d, '20:30', 2, 'SQLTEST', null, '+34 600 000 111', null, 'en');
    raise exception 'FAIL 3a fourth request should have been refused';
  exception when others then
    get stacked diagnostics err = message_text;
    if err <> 'too_many_requests' then raise exception 'FAIL 3a expected too_many_requests, got %', err; end if;
  end;
  n := n + 1;
  -- same last 9 digits, different country-prefix formatting: still capped
  begin
    perform request_reservation(d, '20:30', 2, 'SQLTEST', null, '0034600000111', null, 'en');
    raise exception 'FAIL 3b 0034-prefixed number should have been capped';
  exception when others then
    get stacked diagnostics err = message_text;
    if err <> 'too_many_requests' then raise exception 'FAIL 3b expected too_many_requests, got %', err; end if;
  end;
  n := n + 1;
  begin
    perform request_reservation(d, '20:30', 2, 'SQLTEST', null, '600000111', null, 'en');
    raise exception 'FAIL 3c national-format number should have been capped';
  exception when others then
    get stacked diagnostics err = message_text;
    if err <> 'too_many_requests' then raise exception 'FAIL 3c expected too_many_requests, got %', err; end if;
  end;
  n := n + 1;
  perform request_reservation(d, '20:30', 2, 'SQLTEST', null, '+34 600 000 222', null, 'en');
  n := n + 1;
  delete from reservations where name = 'SQLTEST';

  -- 3d. Blank / short phones (< 6 digits) are not capped.
  delete from reservations where name = 'SQLTEST';
  perform request_reservation(d, '19:00', 2, 'SQLTEST', null, '', null, 'en');
  perform request_reservation(d, '19:30', 2, 'SQLTEST', null, '', null, 'en');
  perform request_reservation(d, '20:00', 2, 'SQLTEST', null, '', null, 'en');
  perform request_reservation(d, '20:30', 2, 'SQLTEST', null, '', null, 'en');
  perform request_reservation(d, '21:00', 2, 'SQLTEST', null, '', null, 'en');
  n := n + 1;
  delete from reservations where name = 'SQLTEST';
  perform request_reservation(d, '19:00', 2, 'SQLTEST', null, '12345', null, 'en');
  perform request_reservation(d, '19:30', 2, 'SQLTEST', null, '12345', null, 'en');
  perform request_reservation(d, '20:00', 2, 'SQLTEST', null, '12345', null, 'en');
  perform request_reservation(d, '20:30', 2, 'SQLTEST', null, '12345', null, 'en');
  perform request_reservation(d, '21:00', 2, 'SQLTEST', null, '12345', null, 'en');
  n := n + 1;
  delete from reservations where name = 'SQLTEST';

  -- 4. decide_reservation: approve / decline / errors.
  rid := request_reservation(d, '19:00', 2, 'SQLTEST', 'a@b.co', '+34 611 000 001', null, 'en');
  rr := decide_reservation(rid, 'approve', null); n := n + 1;
  if rr.status <> 'confirmed' or rr.decided_at is null then raise exception 'FAIL 4a approve: got % / %', rr.status, rr.decided_at; end if;
  begin
    perform decide_reservation(rid, 'approve', null);
    raise exception 'FAIL 4b second decision should be refused';
  exception when others then
    get stacked diagnostics err = message_text;
    if err <> 'not_pending' then raise exception 'FAIL 4b expected not_pending, got %', err; end if;
  end;
  n := n + 1;

  rid2 := request_reservation(d, '19:30', 2, 'SQLTEST', null, '+34 611 000 002', null, 'es');
  rr := decide_reservation(rid2, 'decline', '   Fully booked, sorry   '); n := n + 1;
  if rr.status <> 'declined' or rr.decline_reason <> 'Fully booked, sorry' then
    raise exception 'FAIL 4c decline: got % / %', rr.status, rr.decline_reason; end if;

  rid2 := request_reservation(d, '20:00', 2, 'SQLTEST', null, '+34 611 000 003', null, 'es');
  rr := decide_reservation(rid2, 'decline', '   '); n := n + 1;
  if rr.decline_reason is not null then raise exception 'FAIL 4d blank reason should be null: got %', rr.decline_reason; end if;

  begin
    perform decide_reservation('00000000-0000-0000-0000-000000000000', 'approve', null);
    raise exception 'FAIL 4e unknown id should be refused';
  exception when others then
    get stacked diagnostics err = message_text;
    if err <> 'not_found' then raise exception 'FAIL 4e expected not_found, got %', err; end if;
  end;
  n := n + 1;

  rid2 := request_reservation(d, '20:30', 2, 'SQLTEST', null, '+34 611 000 004', null, 'en');
  begin
    perform decide_reservation(rid2, 'delete', null);
    raise exception 'FAIL 4f bad action should be refused';
  exception when others then
    get stacked diagnostics err = message_text;
    if err <> 'invalid_action' then raise exception 'FAIL 4f expected invalid_action, got %', err; end if;
  end;
  n := n + 1;

  insert into reservations (date, time, guests, name, phone, status, created_at)
  values (d, '21:00', 2, 'SQLTEST', '+34 611 000 005', 'pending', old_ts) returning id into rid2;
  begin
    perform decide_reservation(rid2, 'approve', null);
    raise exception 'FAIL 4g lapsed request should be refused';
  exception when others then
    get stacked diagnostics err = message_text;
    if err <> 'lapsed' then raise exception 'FAIL 4g expected lapsed, got %', err; end if;
  end;
  n := n + 1;
  delete from reservations where name = 'SQLTEST';

  -- 4h. A fresh pending request whose slot already passed (yesterday 19:00):
  --     approve is refused with past_slot, decline still works.
  insert into reservations (date, time, guests, name, phone, status)
  values (((now() at time zone (select timezone from settings limit 1))::date) - 1, '19:00', 2, 'SQLTEST', '+34 611 000 006', 'pending')
  returning id into rid2;
  begin
    perform decide_reservation(rid2, 'approve', null);
    raise exception 'FAIL 4h past slot approve should be refused';
  exception when others then
    get stacked diagnostics err = message_text;
    if err <> 'past_slot' then raise exception 'FAIL 4h expected past_slot, got %', err; end if;
  end;
  n := n + 1;
  rr := decide_reservation(rid2, 'decline', 'x'); n := n + 1;
  if rr.status <> 'declined' then raise exception 'FAIL 4i declining a past slot should work: got %', rr.status; end if;
  delete from reservations where name = 'SQLTEST';

  -- 5. Declining frees seats: six fresh pending parties of 6 fill 36; declining one leaves 30.
  insert into reservations (date, time, guests, name, phone, status)
  select d, '19:00', 6, 'SQLTEST', '000', 'pending' from generate_series(1, 6);
  select id into rid from reservations where name = 'SQLTEST' limit 1;
  perform decide_reservation(rid, 'decline', null);
  res := check_capacity(d, '20:00', 5); n := n + 1;  -- 30 + 5 = 35 <= 40
  if res is not null then raise exception 'FAIL 5 declining should free seats: got %', res; end if;
  delete from reservations where name = 'SQLTEST';

  -- 6. expire_pending_reservations flips only stale pending rows.
  insert into reservations (date, time, guests, name, phone, status, created_at)
  values (d, '19:00', 2, 'SQLTEST old', '000', 'pending', old_ts);
  insert into reservations (date, time, guests, name, phone, status)
  values (d, '19:30', 2, 'SQLTEST fresh', '000', 'pending');
  select count(*) into cnt from expire_pending_reservations() e where e.name = 'SQLTEST old';
  n := n + 1;
  if cnt <> 1 then raise exception 'FAIL 6a stale row should be returned once: got %', cnt; end if;
  if (select status from reservations where name = 'SQLTEST old') <> 'expired'
     or (select decided_at from reservations where name = 'SQLTEST old') is null then
    raise exception 'FAIL 6b stale row should be expired with decided_at'; end if;
  n := n + 1;
  if (select status from reservations where name = 'SQLTEST fresh') <> 'pending' then
    raise exception 'FAIL 6c fresh row must stay pending'; end if;
  n := n + 1;
  delete from reservations where name like 'SQLTEST%';

  -- 7. Privileges: server-only.
  n := n + 1;
  if has_function_privilege('anon', 'decide_reservation(uuid,text,text)', 'execute')
     or has_function_privilege('authenticated', 'decide_reservation(uuid,text,text)', 'execute') then
    raise exception 'FAIL 7a decide_reservation must not be callable by anon/authenticated'; end if;
  if has_function_privilege('anon', 'expire_pending_reservations()', 'execute')
     or has_function_privilege('authenticated', 'expire_pending_reservations()', 'execute') then
    raise exception 'FAIL 7b expire_pending_reservations must not be callable by anon/authenticated'; end if;
  if has_function_privilege('service_role', 'decide_reservation(uuid,text,text)', 'execute') is not true
     or has_function_privilege('service_role', 'expire_pending_reservations()', 'execute') is not true then
    raise exception 'FAIL 7c service_role must execute both'; end if;

  raise exception 'PASS: % assertions', n;
end $$;
