-- supabase/migrations/0009_decide_reject_past_slot.sql
--
-- decide_reservation() must not approve a pending request whose date/time has
-- already passed (the guest would be emailed "confirmed" for a past slot).
-- Declining a past request stays allowed.

create or replace function decide_reservation(p_id uuid, p_action text, p_reason text)
returns reservations
language plpgsql
security definer
set search_path = public
as $$
declare
  v reservations%rowtype;
begin
  if p_action not in ('approve', 'decline') then
    raise exception 'invalid_action' using errcode = 'P0001';
  end if;

  select * into v from reservations where id = p_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v.status <> 'pending' then
    raise exception 'not_pending' using errcode = 'P0001';
  end if;
  if not reservation_holds_seats(v.status, v.created_at) then
    -- stale: its seats were already released, so approving could overbook.
    raise exception 'lapsed' using errcode = 'P0001';
  end if;
  if p_action = 'approve'
     and (v.date + v.time::time) < (now() at time zone (select timezone from settings limit 1)) then
    -- the booking time is already in the past (restaurant local time).
    raise exception 'past_slot' using errcode = 'P0001';
  end if;

  if p_action = 'approve' then
    update reservations set status = 'confirmed', decided_at = now()
     where id = p_id returning * into v;
  else
    update reservations
       set status = 'declined',
           decided_at = now(),
           decline_reason = nullif(left(trim(coalesce(p_reason, '')), 500), '')
     where id = p_id returning * into v;
  end if;
  return v;
end;
$$;

revoke all on function decide_reservation(uuid, text, text) from public, anon, authenticated;
grant execute on function decide_reservation(uuid, text, text) to service_role;

comment on function decide_reservation(uuid, text, text) is
  'Approve or decline a PENDING, non-lapsed request. Approving a request whose time has already passed is refused. Errors (exception message): invalid_action, not_found, not_pending, lapsed, past_slot. Server only.';
