// src/lib/availabilityData.js
//
// Thin client for the get_availability Postgres function (see
// supabase/migrations/0005_availability_capacity.sql). Works with any
// supabase-js client. The function is callable by the public (anon) role and
// returns per-slot aggregates only, never guest rows.

export async function fetchAvailability(supabaseClient, dateStr, guests, slots) {
  if (!slots || slots.length === 0) return []
  const { data, error } = await supabaseClient.rpc('get_availability', {
    p_date: dateStr,
    p_guests: guests,
    p_slots: slots,
  })
  if (error) throw error
  return data || []
}

// Reasons meaning "there isn't room" are shown to guests as "Fully booked";
// everything else (too soon, too far ahead, party too large) as "Unavailable".
const FULL_REASONS = new Set(['full', 'pacing', 'large_parties'])

export function unavailableKind(reason) {
  if (!reason) return null
  return FULL_REASONS.has(reason) ? 'full' : 'unavailable'
}
