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

/**
 * Compute available time slots for a given date.
 *
 * @param {string} dateStr - Date in 'YYYY-MM-DD' format. Must be a valid date
 *   string; no fallback is provided for missing/invalid input.
 * @param {Array} rules - service_rules rows. Expected shape:
 *   [{weekday, service, first_seating, last_seating, slot_minutes, active}, ...]
 * @param {Array} overrides - date_overrides rows (may contain any dates; only
 *   ones matching dateStr are considered). Expected shape:
 *   [
 *     {date, kind: 'closed'},
 *     {date, kind: 'hours', first_seating, last_seating},
 *     {date, kind: 'capacity', ...} (treated as no-op by this function),
 *   ]
 *
 * @returns {Array<string>} Array of 'HH:MM' strings, or null if the restaurant
 *   is closed that day.
 *
 * @throws {Error} If a 'hours' override lacks first_seating or last_seating,
 *   or if slotMinutes is invalid.
 */
export function slotsForDate(dateStr, rules, overrides) {
  // T12:00 avoids any DST/midnight timezone edge affecting which weekday
  // this resolves to — same technique the old reservationHours.js used.
  const weekday = new Date(`${dateStr}T12:00:00`).getDay()
  const override = (overrides || []).find(o => o.date === dateStr)

  if (override?.kind === 'closed') return null

  if (override?.kind === 'hours') {
    if (!override.first_seating || !override.last_seating) {
      throw new Error(
        `date_override for ${dateStr} has kind "hours" but is missing first_seating/last_seating`
      )
    }
    const dayRules = rules.filter(r => r.weekday === weekday && r.active)
    const slotMinutes = dayRules[0]?.slot_minutes ?? 30
    return generateSlots(override.first_seating, override.last_seating, slotMinutes)
  }

  const dayRules = rules.filter(r => r.weekday === weekday && r.active)
  if (dayRules.length === 0) return null

  return dayRules.flatMap(r => generateSlots(r.first_seating, r.last_seating, r.slot_minutes))
}
