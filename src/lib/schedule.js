// src/lib/schedule.js
//
// Pure helpers for time slots. The database decides what is open on a date
// (weekly rules + that date's overrides, via effective_services /
// get_public_schedule); these functions only turn its answer into slot lists
// and display text. No Supabase, no network: see scheduleData.js.

export function toMinutes(hhmm) {
  const [h, m] = hhmm.split(':').map(Number)
  return h * 60 + m
}

export function toHHMM(totalMinutes) {
  const h = Math.floor(totalMinutes / 60).toString().padStart(2, '0')
  const m = (totalMinutes % 60).toString().padStart(2, '0')
  return `${h}:${m}`
}

// Inclusive of both `first` and `last` — matches the previous hardcoded
// DINNER_TIMES/SUNDAY_TIMES arrays, which both ended exactly on last seating.
export function generateSlots(firstSeating, lastSeating, slotMinutes) {
  if (slotMinutes <= 0) {
    throw new Error(`slotMinutes must be positive, got ${slotMinutes}`)
  }
  const start = toMinutes(firstSeating)
  const end = toMinutes(lastSeating)
  const slots = []
  for (let t = start; t <= end; t += slotMinutes) {
    slots.push(toHHMM(t))
  }
  return slots
}

// Slots for every service open on a date, as returned by the database's
// effective_services / get_public_schedule. null means closed.
export function slotsFromServices(services) {
  if (!services || services.length === 0) return null
  const all = services.flatMap(s => generateSlots(s.first_seating, s.last_seating, s.slot_minutes))
  return [...new Set(all)].sort()
}

// "13:00–15:30 · 19:00–22:00": the opening windows for display.
export function describeHours(services) {
  if (!services || services.length === 0) return ''
  return [...new Set(services.map(s => `${s.first_seating}–${s.last_seating}`))].join(' · ')
}
