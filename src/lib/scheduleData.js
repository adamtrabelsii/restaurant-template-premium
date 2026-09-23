// src/lib/scheduleData.js
//
// Reads what is open on a date from the database (get_public_schedule) and the
// few public settings (get_public_settings). The database computes the
// effective schedule (weekly rules + that date's overrides); the configuration
// tables themselves are not publicly readable.

export async function fetchPublicSchedule(supabaseClient, dateStr) {
  const { data, error } = await supabaseClient.rpc('get_public_schedule', { p_date: dateStr })
  if (error) throw error
  return { services: data?.services || [], note: data?.note ?? null }
}

const DEFAULT_SETTINGS = { response_sla_hours: 24, max_party_size_online: 10, booking_horizon_days: 60 }

// Never throws: the booking form must still work if this call fails.
export async function fetchPublicSettings(supabaseClient) {
  try {
    const { data, error } = await supabaseClient.rpc('get_public_settings')
    if (error || !data) return { ...DEFAULT_SETTINGS }
    return { ...DEFAULT_SETTINGS, ...data }
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}
