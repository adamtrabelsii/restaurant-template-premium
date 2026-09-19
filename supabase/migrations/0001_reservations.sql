-- supabase/migrations/0001_reservations.sql
create table if not exists reservations (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  date date not null,
  time text not null,
  guests int not null,
  name text not null,
  email text not null,
  phone text not null,
  notes text,
  status text not null default 'pending'
    check (status in ('pending', 'confirmed', 'cancelled', 'seated', 'no_show')),
  locale text not null default 'es'
    check (locale in ('en', 'es'))
);

alter table reservations enable row level security;

-- No policy is granted to `anon` — with RLS enabled and zero matching
-- policies, anonymous access is fully denied by default. Public inserts
-- only happen via api/reservations.js, which uses the service_role key
-- and therefore bypasses RLS entirely.
-- `authenticated` here is expected to mean the single trusted admin/staff
-- account created via Supabase Auth (per the approved single-tenant,
-- single-admin design), NOT a general customer-login pool. This policy
-- grants unscoped CRUD to any `authenticated` user with no per-row
-- ownership checks, which is safe only under that assumption. If
-- customer-facing auth is ever added to this Supabase project, this
-- policy must be revisited (e.g. scoped by ownership/role) before that
-- change ships.
create policy "authenticated_full_access"
  on reservations
  for all
  to authenticated
  using (true)
  with check (true);
