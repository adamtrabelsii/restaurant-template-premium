-- supabase/migrations/0014_tables.sql
--
-- Physical tables, for the admin "Floor plan" day view (see
-- docs/superpowers/specs/2026-09-25-floor-plan-design.md). This is a staff
-- organising tool ONLY: it has zero effect on the online booking capacity
-- engine (check_capacity / effective_services / request_reservation,
-- Phases 2-4 — none of those are touched by this migration). A reservation
-- can exist with no table assigned; staff assigns one whenever convenient
-- from the Floor plan tab.

create table if not exists tables (
  id uuid primary key default gen_random_uuid(),
  number text not null,
  seats int not null check (seats > 0),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- Unique among ACTIVE tables only, case-insensitive, so a retired table's
-- name/number can be reused later without a permanent unique-name graveyard.
create unique index tables_number_active_unique on tables (lower(number)) where active;

alter table tables enable row level security;
-- Staff-only, matching every other admin-managed table in this schema
-- (capacity_blocks, service_rules, etc.) — no anon policy: guests never see
-- or choose a table.
create policy "authenticated_full_access" on tables
  for all to authenticated using (true) with check (true);

-- Nullable: a booking can exist unassigned. Deleting a table un-assigns its
-- reservations (never deletes them) rather than failing or cascading.
alter table reservations add column table_id uuid references tables(id) on delete set null;
