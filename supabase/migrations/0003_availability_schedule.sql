-- supabase/migrations/0003_availability_schedule.sql
--
-- Foundations for the availability system (see
-- docs/superpowers/specs/2026-09-21-reservation-availability-design.md).
-- This migration only adds schema + seed data matching the CURRENT
-- hardcoded schedule (src/lib/reservationHours.js, being deleted in this
-- same phase). Nothing here enforces capacity yet — max_covers,
-- pacing_max_covers and max_large_parties are seeded generously high
-- (999) and unread by any application code until Phase 2.

-- Single-row global settings. The boolean-primary-key trick keeps it a
-- true singleton: a second insert can only be id=true again, which the
-- primary key rejects.
create table if not exists settings (
  id boolean primary key default true check (id),
  timezone text not null default 'Europe/Madrid',
  booking_horizon_days int not null default 60,
  cutoff_minutes int not null default 120,
  max_party_size_online int not null default 10,
  large_party_threshold int not null default 7,
  pending_hold_hours int not null default 24,
  response_sla_hours int not null default 24,
  overbook_pct numeric not null default 0
);
insert into settings (id) values (true) on conflict do nothing;

-- Recurring weekly schedule. weekday follows JS Date#getDay(): 0=Sunday,
-- 1=Monday, ..., 6=Saturday. A weekday with no active row is closed.
create table if not exists service_rules (
  id uuid primary key default gen_random_uuid(),
  weekday int not null check (weekday between 0 and 6),
  service text not null,
  first_seating text not null,
  last_seating text not null,
  slot_minutes int not null default 30,
  max_covers int not null default 999,
  pacing_max_covers int not null default 999,
  max_large_parties int not null default 999,
  active boolean not null default true
);

-- Per-date exceptions: closures, one-off hours, capacity changes.
-- kind='closed' overrides everything for that date/service.
-- kind='hours' replaces first_seating/last_seating for that date.
-- kind='capacity' is unused until Phase 2.
create table if not exists date_overrides (
  id uuid primary key default gen_random_uuid(),
  date date not null,
  service text,
  kind text not null check (kind in ('closed', 'hours', 'capacity')),
  first_seating text,
  last_seating text,
  max_covers int,
  pacing_max_covers int,
  public_note text,
  internal_note text
);

-- How long a table is occupied, banded by party size. Unused by any
-- application code until Phase 2's occupancy calculation.
create table if not exists turn_times (
  id uuid primary key default gen_random_uuid(),
  min_guests int not null,
  max_guests int not null,
  minutes int not null
);

-- RLS: these are restaurant configuration, not guest data — safe to be
-- publicly readable (the guest-facing booking form needs to read them
-- directly). Writes are staff-only, matching the existing pattern in
-- 0001_reservations.sql's "authenticated_full_access" policy.
alter table settings enable row level security;
alter table service_rules enable row level security;
alter table date_overrides enable row level security;
alter table turn_times enable row level security;

create policy "public_read" on settings for select to anon, authenticated using (true);
create policy "authenticated_write" on settings for all to authenticated using (true) with check (true);

create policy "public_read" on service_rules for select to anon, authenticated using (true);
create policy "authenticated_write" on service_rules for all to authenticated using (true) with check (true);

create policy "public_read" on date_overrides for select to anon, authenticated using (true);
create policy "authenticated_write" on date_overrides for all to authenticated using (true) with check (true);

create policy "public_read" on turn_times for select to anon, authenticated using (true);
create policy "authenticated_write" on turn_times for all to authenticated using (true) with check (true);

-- Seed: reproduce the exact current hardcoded schedule.
-- Closed Mondays (weekday=1 — simply has no row).
-- Sunday lunch 13:00-15:30.
insert into service_rules (weekday, service, first_seating, last_seating, slot_minutes) values
  (0, 'lunch', '13:00', '15:30', 30);
-- Tuesday-Saturday dinner 19:00-22:00.
insert into service_rules (weekday, service, first_seating, last_seating, slot_minutes) values
  (2, 'dinner', '19:00', '22:00', 30),
  (3, 'dinner', '19:00', '22:00', 30),
  (4, 'dinner', '19:00', '22:00', 30),
  (5, 'dinner', '19:00', '22:00', 30),
  (6, 'dinner', '19:00', '22:00', 30);

-- Seed: turn times from the design doc's proposed defaults (§4.2).
-- Not yet used by any code — Phase 2 reads this.
insert into turn_times (min_guests, max_guests, minutes) values
  (1, 2, 90),
  (3, 4, 105),
  (5, 6, 120),
  (7, 999, 150);
