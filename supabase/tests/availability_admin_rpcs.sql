-- supabase/tests/availability_admin_rpcs.sql
do $$
declare
  d date; n int := 0; err text; r record; cnt int; bands jsonb; saved jsonb;
  today date := (now() at time zone (select timezone from settings limit 1))::date;
begin
  d := today + 7;
  while extract(dow from d) <> 3 or exists (select 1 from reservations where date = d) or exists (select 1 from date_overrides where date = d) loop d := d + 1; end loop;

  -- 1. admin_month_overview for a free Wednesday and the days around it.
  select * into r from admin_month_overview(d, d); n := n + 1;
  if r.day <> d or r.is_open is not true or r.capacity <> 40 or r.peak_covers <> 0 or r.booked_covers <> 0
     or r.request_count <> 0 or r.overridden is not false then
    raise exception 'FAIL 1a empty open day: %', to_jsonb(r); end if;

  insert into reservations (date, time, guests, name, phone, status) values
    (d, '19:00', 6, 'SQLTEST', '000', 'confirmed'),   -- occupies 19:00-21:00
    (d, '20:00', 4, 'SQLTEST', '000', 'pending'),     -- occupies 20:00-21:45 (105 min)
    (d, '19:30', 2, 'SQLTEST', '000', 'cancelled');   -- holds nothing
  select * into r from admin_month_overview(d, d); n := n + 1;
  if r.booked_covers <> 10 or r.peak_covers <> 10 or r.request_count <> 1 then
    raise exception 'FAIL 1b load: %', to_jsonb(r); end if;

  insert into date_overrides (date, service, kind) values (d, null, 'closed');
  select * into r from admin_month_overview(d, d); n := n + 1;
  if r.is_open is not false or r.capacity is not null or r.overridden is not true or r.booked_covers <> 10 then
    raise exception 'FAIL 1c closed day still shows its bookings: %', to_jsonb(r); end if;
  delete from date_overrides where date = d;
  delete from reservations where name = 'SQLTEST';

  -- 2. Range: 3 days returns 3 rows, capped at 62 days.
  select count(*) into cnt from admin_month_overview(d, d + 2); n := n + 1;
  if cnt <> 3 then raise exception 'FAIL 2a expected 3 rows, got %', cnt; end if;
  select count(*) into cnt from admin_month_overview(d, d + 400); n := n + 1;
  if cnt <> 63 then raise exception 'FAIL 2b range cap: got % rows', cnt; end if;

  -- 3. admin_replace_turn_times: validates, then replaces atomically.
  select jsonb_agg(to_jsonb(t)) into saved from (select min_guests, max_guests, minutes from turn_times order by min_guests) t;
  begin
    perform admin_replace_turn_times('[{"min_guests":1,"max_guests":4,"minutes":90},{"min_guests":4,"max_guests":8,"minutes":120}]'::jsonb);
    raise exception 'FAIL 3a overlapping bands accepted';
  exception when others then
    get stacked diagnostics err = message_text;
    if err <> 'invalid_turn_times' then raise exception 'FAIL 3a expected invalid_turn_times, got %', err; end if;
  end;
  n := n + 1;
  begin
    perform admin_replace_turn_times('[]'::jsonb);
    raise exception 'FAIL 3b empty list accepted';
  exception when others then
    get stacked diagnostics err = message_text;
    if err <> 'invalid_turn_times' then raise exception 'FAIL 3b expected invalid_turn_times, got %', err; end if;
  end;
  n := n + 1;
  if (select count(*) from turn_times) <> jsonb_array_length(saved) then raise exception 'FAIL 3c a refused call must not change turn_times'; end if;
  n := n + 1;
  perform admin_replace_turn_times('[{"min_guests":1,"max_guests":3,"minutes":60},{"min_guests":4,"max_guests":999,"minutes":100}]'::jsonb);
  if (select count(*) from turn_times) <> 2 or turn_minutes(3) <> 60 or turn_minutes(9) <> 100 then
    raise exception 'FAIL 3d replacement not applied'; end if;
  n := n + 1;
  perform admin_replace_turn_times(saved);
  if (select count(*) from turn_times) <> jsonb_array_length(saved) then raise exception 'FAIL 3e restore'; end if;
  n := n + 1;

  -- 4. Privileges: authenticated (the admin) and server only.
  n := n + 1;
  if has_function_privilege('anon', 'admin_month_overview(date,date)', 'execute')
     or has_function_privilege('anon', 'admin_replace_turn_times(jsonb)', 'execute') then
    raise exception 'FAIL 4a anon must not run admin functions'; end if;
  if has_function_privilege('authenticated', 'admin_month_overview(date,date)', 'execute') is not true
     or has_function_privilege('authenticated', 'admin_replace_turn_times(jsonb)', 'execute') is not true then
    raise exception 'FAIL 4b authenticated must run admin functions'; end if;

  raise exception 'PASS: % assertions', n;
end $$;
