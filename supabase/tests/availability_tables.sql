-- supabase/tests/availability_tables.sql
-- Run via execute_sql. Always ends by raising an exception:
--   'PASS: n assertions' or 'FAIL ...' naming the assertion.
-- Uses only ZZTEST-prefixed table numbers and SQLTEST-prefixed reservation
-- names, and cleans up everything it creates, even on failure paths tested
-- via nested exception blocks.

do $$
declare
  n int := 0;
  t1 uuid;
  t2 uuid;
  rid uuid;
  cnt int;
  d date := ((now() at time zone (select timezone from settings limit 1))::date) + 7;
begin
  delete from tables where number ilike 'ZZTEST%';

  -- 1. Basic insert/read.
  insert into tables (number, seats) values ('ZZTEST1', 4) returning id into t1;
  n := n + 1;
  if (select seats from tables where id = t1) <> 4 then raise exception 'FAIL 1 basic insert/read'; end if;

  -- 2. Partial unique index: duplicate active number rejected, case-insensitive.
  n := n + 1;
  begin
    insert into tables (number, seats) values ('ZZTEST1', 2);
    raise exception 'FAIL 2a duplicate active number accepted';
  exception when unique_violation then null; end;
  n := n + 1;
  begin
    insert into tables (number, seats) values ('zztest1', 2);
    raise exception 'FAIL 2b case-insensitive duplicate accepted';
  exception when unique_violation then null; end;

  -- 3. Retiring a table frees its name for reuse.
  update tables set active = false where id = t1;
  n := n + 1;
  insert into tables (number, seats) values ('ZZTEST1', 6) returning id into t2;
  if t2 is null then raise exception 'FAIL 3 name not reusable after retiring'; end if;

  -- 4. seats must be a positive integer.
  n := n + 1;
  begin
    insert into tables (number, seats) values ('ZZTEST2', 0);
    raise exception 'FAIL 4a seats=0 accepted';
  exception when check_violation then null; end;
  n := n + 1;
  begin
    insert into tables (number, seats) values ('ZZTEST2', -1);
    raise exception 'FAIL 4b negative seats accepted';
  exception when check_violation then null; end;

  -- 5. Deleting a table un-assigns its reservations; never deletes them.
  insert into reservations (date, time, guests, name, phone, status, table_id)
    values (d, '19:00', 2, 'SQLTEST', '000', 'confirmed', t2) returning id into rid;
  n := n + 1;
  if (select table_id from reservations where id = rid) <> t2 then raise exception 'FAIL 5a table_id not set on insert'; end if;
  delete from tables where id = t2;
  n := n + 1;
  if not exists (select 1 from reservations where id = rid) then raise exception 'FAIL 5b reservation was deleted, should only be unassigned'; end if;
  n := n + 1;
  if (select table_id from reservations where id = rid) is not null then raise exception 'FAIL 5c table_id should be null after the table was deleted'; end if;
  delete from reservations where id = rid;

  -- 6. RLS: anon has zero access (matches every other staff-only table).
  n := n + 1;
  set local role anon;
  select count(*) into cnt from tables;
  reset role;
  if cnt <> 0 then raise exception 'FAIL 6 anon can read tables (% rows)', cnt; end if;

  -- 7. authenticated_full_access policy exists (existence check, matching the
  --    established pattern for every other staff-only table in this schema).
  n := n + 1;
  if not exists (select 1 from pg_policies where tablename = 'tables' and policyname = 'authenticated_full_access') then
    raise exception 'FAIL 7 authenticated_full_access policy missing';
  end if;

  delete from tables where number ilike 'ZZTEST%';
  raise exception 'PASS: % assertions', n;
end $$;
