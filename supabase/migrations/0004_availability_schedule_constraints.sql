-- supabase/migrations/0004_availability_schedule_constraints.sql
--
-- Follow-up to 0003_availability_schedule.sql: adds uniqueness constraints
-- that 0003's seed inserts should have had from the start. Without these,
-- service_rules and turn_times (both gen_random_uuid() PKs with no natural
-- key) had no protection against duplicate rows if that migration were ever
-- accidentally re-applied — unlike settings, which already used
-- `on conflict do nothing` against its boolean singleton PK.
--
-- These constraints also double as a correctness guard: they stop two
-- contradictory rules for the same weekday+service, or two turn-time bands
-- covering the same guest-count range, from ever coexisting.

alter table service_rules
  add constraint service_rules_weekday_service_key unique (weekday, service);

alter table turn_times
  add constraint turn_times_min_max_guests_key unique (min_guests, max_guests);
