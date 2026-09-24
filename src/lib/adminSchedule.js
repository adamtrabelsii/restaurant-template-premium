// src/lib/adminSchedule.js
//
// Pure helpers for the admin Calendar and Settings pages: month maths, building
// and validating the rows the forms write, plain-language descriptions and
// warnings. No React, no network. The database has matching constraints; these
// give the manager friendly messages before anything is sent.

const TIME_RE = /^([01][0-9]|2[0-3]):[0-5][0-9]$/
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const pad = (n) => String(n).padStart(2, '0')
const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))
const isInt = (v) => Number.isInteger(v)
const numOrNull = (v) => (v === '' || v === null || v === undefined ? null : Number(v))

export function monthBounds(year, month) {
  const last = new Date(year, month, 0).getDate()
  return { from: `${year}-${pad(month)}-01`, to: `${year}-${pad(month)}-${pad(last)}` }
}

export function shiftMonth(year, month, delta) {
  const idx = year * 12 + (month - 1) + delta
  return { year: Math.floor(idx / 12), month: (idx % 12) + 1 }
}

// Weeks (Monday first) of { date: 'YYYY-MM-DD' | null } cells.
export function monthGrid(year, month) {
  const days = new Date(year, month, 0).getDate()
  const lead = (new Date(year, month - 1, 1).getDay() + 6) % 7
  const cells = []
  for (let i = 0; i < lead; i++) cells.push({ date: null })
  for (let d = 1; d <= days; d++) cells.push({ date: `${year}-${pad(month)}-${pad(d)}` })
  while (cells.length % 7 !== 0) cells.push({ date: null })
  const weeks = []
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7))
  return weeks
}

const fail = (error) => ({ ok: false, error })

export function buildOverride({ date, kind, service, first, last, maxCovers, pacing, publicNote, internalNote, requireCapacity = false }) {
  if (!DATE_RE.test(date || '')) return fail('Pick a date.')
  if (!['closed', 'hours', 'capacity', 'stop_sell'].includes(kind)) return fail('Unknown change type.')
  const svc = (service || '').trim() || null
  const row = {
    date, kind, service: svc,
    first_seating: null, last_seating: null, max_covers: null, pacing_max_covers: null,
    public_note: (publicNote || '').trim().slice(0, 200) || null,
    internal_note: (internalNote || '').trim().slice(0, 500) || null,
  }
  if (kind === 'hours' || kind === 'stop_sell') {
    if (!TIME_RE.test(first || '') || !TIME_RE.test(last || '')) return fail('Enter the first and last time as HH:MM.')
    if (toMin(first) > toMin(last)) return fail('The first time must not be after the last time.')
    row.first_seating = first
    row.last_seating = last
  }
  if (kind === 'capacity' || kind === 'hours') {
    const mc = numOrNull(maxCovers)
    const pc = numOrNull(pacing)
    for (const v of [mc, pc]) {
      if (v !== null && (!isInt(v) || v < 0)) return fail('Seats and arrivals must be whole numbers, 0 or more.')
    }
    if (kind === 'capacity' && (mc === 0 || pc === 0)) return fail('To stop bookings for a day, use Close instead of 0.')
    if (kind === 'capacity' && mc === null && pc === null) return fail('Enter the seats or the arrivals per slot.')
    if (kind === 'hours' && requireCapacity) {
      if (!svc) return fail('Name the service (for example dinner) for a special opening.')
      if (mc === null || mc < 1) return fail('Enter how many seats the special opening has.')
    }
    row.max_covers = mc
    row.pacing_max_covers = pc
  }
  return { ok: true, row }
}

export function buildBlock({ date, start, end, covers, reason }) {
  if (!DATE_RE.test(date || '')) return fail('Pick a date.')
  if (!TIME_RE.test(start || '') || !TIME_RE.test(end || '')) return fail('Enter the start and end time as HH:MM.')
  if (toMin(start) >= toMin(end)) return fail('The block must end after it starts.')
  const c = numOrNull(covers)
  if (c === null || !isInt(c) || c < 1) return fail('Enter how many seats to block (1 or more).')
  return { ok: true, row: { date, start_time: start, end_time: end, covers_blocked: c, reason: (reason || '').trim().slice(0, 200) || null } }
}

const scope = (service) => (service ? `(${service})` : '(all services)')

export function describeOverride(o) {
  switch (o.kind) {
    case 'closed': return `Closed ${scope(o.service)}`
    case 'hours': return `Hours ${o.first_seating}–${o.last_seating} ${scope(o.service)}`
    case 'stop_sell': return `Not bookable ${o.first_seating}–${o.last_seating} ${scope(o.service)}`
    case 'capacity': {
      const parts = []
      if (o.max_covers !== null && o.max_covers !== undefined) parts.push(`${o.max_covers} seats`)
      if (o.pacing_max_covers !== null && o.pacing_max_covers !== undefined) parts.push(`${o.pacing_max_covers} arrivals per slot`)
      return `Capacity ${parts.join(', ')} ${scope(o.service)}`
    }
    default: return o.kind
  }
}

export function describeBlock(b) {
  return `${b.start_time}–${b.end_time}: ${b.covers_blocked} seats blocked${b.reason ? ` (${b.reason})` : ''}`
}

export function validateRule(r) {
  if (!isInt(r.weekday) || r.weekday < 0 || r.weekday > 6) return 'Pick a weekday.'
  const service = String(r.service || '').trim()
  if (!service || service.length > 30) return 'Give the service a short name (for example dinner).'
  if (!TIME_RE.test(r.first_seating || '') || !TIME_RE.test(r.last_seating || '')) return 'Times must look like 19:00.'
  if (toMin(r.first_seating) > toMin(r.last_seating)) return 'The first seating must not be after the last seating.'
  if (!isInt(r.slot_minutes) || r.slot_minutes < 5 || r.slot_minutes > 240) return 'Slot length must be between 5 and 240 minutes.'
  for (const [k, label] of [['max_covers', 'Seats'], ['pacing_max_covers', 'Arrivals per slot'], ['max_large_parties', 'Large parties']]) {
    if (!isInt(r[k]) || r[k] < 0) return `${label} must be a whole number, 0 or more.`
  }
  return null
}

export function validateTurnBands(bands) {
  if (!Array.isArray(bands) || bands.length === 0) return 'Add at least one band.'
  for (const b of bands) {
    if (![b.min_guests, b.max_guests, b.minutes].every(isInt)) return 'Every field must be a whole number.'
    if (b.min_guests < 1) return 'Party sizes start at 1.'
    if (b.max_guests < b.min_guests) return 'A band cannot end before it starts.'
    if (b.minutes < 15 || b.minutes > 480) return 'Table time must be between 15 and 480 minutes.'
  }
  const sorted = [...bands].sort((a, b) => a.min_guests - b.min_guests)
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].min_guests <= sorted[i - 1].max_guests) return 'Party-size bands must not overlap.'
  }
  return null
}

const SETTING_RANGES = [
  ['booking_horizon_days', 1, 365, 'Booking horizon (days)'],
  ['cutoff_minutes', 0, 10080, 'Minimum notice (minutes)'],
  ['max_party_size_online', 1, 50, 'Largest party online'],
  ['large_party_threshold', 2, 50, 'Large party from'],
  ['pending_hold_hours', 1, 168, 'Hold requests for (hours)'],
  ['response_sla_hours', 1, 168, 'Promised reply time (hours)'],
  ['max_pending_per_phone', 1, 20, 'Open requests per phone'],
]

export function validateSettings(s) {
  try { new Intl.DateTimeFormat('en', { timeZone: s.timezone }) } catch { return 'Unknown timezone. Use a name like Europe/Madrid.' }
  for (const [key, min, max, label] of SETTING_RANGES) {
    if (!isInt(s[key])) return `${label} must be a whole number.`
    if (s[key] < min || s[key] > max) return `${label} must be between ${min} and ${max}.`
  }
  if (typeof s.overbook_pct !== 'number' || Number.isNaN(s.overbook_pct) || s.overbook_pct < 0 || s.overbook_pct > 50) {
    return 'Overbooking must be between 0 and 50 percent.'
  }
  return null
}

const inWin = (t, first, last) => toMin(String(t)) >= toMin(first) && toMin(String(t)) <= toMin(last)
export const bookingsInWindow = (bookings, first, last) => bookings.filter(b => inWin(b.time, first, last))
export const bookingsOutsideWindow = (bookings, first, last) => bookings.filter(b => !inWin(b.time, first, last))

export function peakWarning(peak, newCapacity) {
  if (peak <= newCapacity) return null
  return `Already ${peak} covers booked at the busiest time, more than ${newCapacity}. Existing bookings stay, but no new ones will fit.`
}

export function pacingWarning(pacing, maxParty) {
  if (pacing === null || pacing === undefined || pacing === '') return null
  if (!(Number(pacing) < Number(maxParty))) return null
  return `Arrivals per slot (${pacing}) is smaller than your largest party (${maxParty}), so bigger parties can never book.`
}

export const bookingsPhrase = (n) => (n === 1 ? 'This booking stays booked.' : `These ${n} bookings stay booked.`)

export const isPastDate = (dateStr, todayStr) => dateStr < todayStr

export function describeRemoval(override, bookings) {
  if (override.kind !== 'hours' || !bookings || bookings.length === 0) return null
  return { text: 'Removing this puts the day back to its normal schedule.' }
}

// Another ACTIVE rule on the same weekday, with a different service name, whose
// seating window shares a minute with the candidate's. Same-named rules are the
// duplicate-name check's business.
export function rulesOverlap(rules, candidate) {
  if (candidate.active === false) return null
  const name = String(candidate.service || '').trim().toLowerCase()
  const a1 = toMin(candidate.first_seating)
  const a2 = toMin(candidate.last_seating)
  for (const o of rules) {
    if (!o.active) continue
    if (o.weekday !== candidate.weekday) continue
    if (candidate.id != null && o.id === candidate.id) continue
    if (String(o.service || '').trim().toLowerCase() === name) continue
    if (toMin(o.first_seating) <= a2 && a1 <= toMin(o.last_seating)) return { other: o }
  }
  return null
}

// YYYY-MM-DD in the restaurant's timezone; browser-local if the zone is invalid.
export function todayIn(timeZone, now = new Date()) {
  try {
    return now.toLocaleDateString('en-CA', { timeZone })
  } catch {
    return now.toLocaleDateString('en-CA')
  }
}

// Minutes a party occupies its table, from the Settings-managed turn-time
// bands (turn_times table). Mirrors the database's turn_minutes() SQL
// function so the floor-plan display agrees with what the capacity engine
// assumes. Falls back to 120 when no band matches, same as the SQL side.
export function turnMinutesFor(guests, bands) {
  const match = (bands || [])
    .filter(b => guests >= b.min_guests && guests <= b.max_guests)
    .sort((a, b) => a.min_guests - b.min_guests)[0]
  return match ? match.minutes : 120
}

// Other bookings on the same table whose [startMinutes, endMinutes) window
// overlaps the given one. Half-open intervals: touching but not overlapping
// (one ends exactly when the other starts) is not a conflict. Bookings must
// already carry startMinutes/endMinutes (computed by the caller from
// b.time + turnMinutesFor(b.guests, bands) via toMinutes) — this function
// stays pure and numeric, no string parsing.
export function tableConflicts(bookings, tableId, startMinutes, endMinutes, excludeId) {
  if (!tableId) return []
  return bookings.filter(b =>
    b.id !== excludeId &&
    b.table_id === tableId &&
    b.startMinutes < endMinutes &&
    startMinutes < b.endMinutes
  )
}
