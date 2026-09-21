-- supabase/migrations/0002_reservations_email_optional.sql
--
-- Makes guest email optional on reservations, per client request: only
-- phone should be required. Already applied to the live project
-- (eimhaaipyrhnmigicsji) in an earlier session; this file was missing from
-- the repo's migration history until now — added for consistency with
-- 0001/0003/0004, not re-applied (would be a no-op regardless, since
-- dropping an already-dropped NOT NULL constraint is idempotent).

alter table reservations alter column email drop not null;
