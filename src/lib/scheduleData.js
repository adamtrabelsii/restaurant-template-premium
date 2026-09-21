// src/lib/scheduleData.js
//
// Fetches the raw rows schedule.js needs from Supabase. Works with any
// supabase-js client — the browser client (src/lib/supabaseClient.js,
// anon key) or a server-side service-role client (api/reservations.js) —
// since service_rules/date_overrides are publicly readable (see
// supabase/migrations/0003_availability_schedule.sql).

export async function fetchScheduleRules(supabaseClient, dateStr) {
  const [rulesResult, overridesResult] = await Promise.all([
    supabaseClient.from('service_rules').select('*').eq('active', true),
    supabaseClient.from('date_overrides').select('*').eq('date', dateStr),
  ])

  if (rulesResult.error) throw rulesResult.error
  if (overridesResult.error) throw overridesResult.error

  return {
    rules: rulesResult.data || [],
    overrides: overridesResult.data || [],
  }
}
