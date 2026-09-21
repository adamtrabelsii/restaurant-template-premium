// src/lib/schedule.js
//
// Pure functions: given plain rows from `service_rules` and `date_overrides`
// (see supabase/migrations/0003_availability_schedule.sql), compute which
// time slots are open on a given date. No Supabase, no network — that's
// scheduleData.js's job. Keeping this pure is what makes it easy to test.

function toMinutes(hhmm) {
  const [h, m] = hhmm.split(':').map(Number)
  return h * 60 + m
}

function toHHMM(totalMinutes) {
  const h = Math.floor(totalMinutes / 60).toString().padStart(2, '0')
  const m = (totalMinutes % 60).toString().padStart(2, '0')
  return `${h}:${m}`
}

// Inclusive of both `first` and `last` — matches the previous hardcoded
// DINNER_TIMES/SUNDAY_TIMES arrays, which both ended exactly on last seating.
export function generateSlots(firstSeating, lastSeating, slotMinutes) {
  const start = toMinutes(firstSeating)
  const end = toMinutes(lastSeating)
  const slots = []
  for (let t = start; t <= end; t += slotMinutes) {
    slots.push(toHHMM(t))
  }
  return slots
}

// dateStr: 'YYYY-MM-DD'. rules: service_rules rows. overrides: date_overrides
// rows (any date — caller may pass all of them or pre-filter, this function
// only looks at ones matching dateStr).
// Returns an array of 'HH:MM' strings, or null if the restaurant is closed
// that day.
export function slotsForDate(dateStr, rules, overrides) {
  // T12:00 avoids any DST/midnight timezone edge affecting which weekday
  // this resolves to — same technique the old reservationHours.js used.
  const weekday = new Date(`${dateStr}T12:00:00`).getDay()
  const override = (overrides || []).find(o => o.date === dateStr)

  if (override?.kind === 'closed') return null

  if (override?.kind === 'hours' && override.first_seating && override.last_seating) {
    const dayRules = rules.filter(r => r.weekday === weekday && r.active)
    const slotMinutes = dayRules[0]?.slot_minutes ?? 30
    return generateSlots(override.first_seating, override.last_seating, slotMinutes)
  }

  const dayRules = rules.filter(r => r.weekday === weekday && r.active)
  if (dayRules.length === 0) return null

  return dayRules.flatMap(r => generateSlots(r.first_seating, r.last_seating, r.slot_minutes))
}
