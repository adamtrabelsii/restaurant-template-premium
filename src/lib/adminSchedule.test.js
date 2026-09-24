import { describe, it, expect } from 'vitest'
import {
  monthBounds, shiftMonth, monthGrid, buildOverride, buildBlock, describeOverride, describeBlock,
  validateRule, validateTurnBands, validateSettings, bookingsOutsideWindow, bookingsInWindow, peakWarning,
  pacingWarning, describeRemoval, isPastDate, bookingsPhrase, rulesOverlap, todayIn,
  turnMinutesFor, tableConflicts,
} from './adminSchedule.js'

describe('month helpers', () => {
  it('monthBounds returns first and last day', () => {
    expect(monthBounds(2026, 10)).toEqual({ from: '2026-10-01', to: '2026-10-31' })
    expect(monthBounds(2028, 2)).toEqual({ from: '2028-02-01', to: '2028-02-29' })
  })
  it('shiftMonth crosses year boundaries', () => {
    expect(shiftMonth(2026, 12, 1)).toEqual({ year: 2027, month: 1 })
    expect(shiftMonth(2026, 1, -1)).toEqual({ year: 2025, month: 12 })
    expect(shiftMonth(2026, 5, 0)).toEqual({ year: 2026, month: 5 })
  })
  it('monthGrid is Monday-first, padded to whole weeks', () => {
    const weeks = monthGrid(2026, 10) // 1 Oct 2026 is a Thursday
    expect(weeks.every(w => w.length === 7)).toBe(true)
    expect(weeks).toHaveLength(5)
    expect(weeks[0].map(c => c.date)).toEqual([null, null, null, '2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04'])
    expect(weeks[4][5].date).toBe('2026-10-31')
    expect(weeks[4][6].date).toBeNull()
    expect(weeks.flat().filter(c => c.date).length).toBe(31)
  })
})

describe('buildOverride', () => {
  const base = { date: '2026-10-07', service: '', first: '', last: '', maxCovers: '', pacing: '', publicNote: '', internalNote: '' }
  it('builds a closed override for all services', () => {
    const out = buildOverride({ ...base, kind: 'closed', publicNote: ' Private event ' })
    expect(out.ok).toBe(true)
    expect(out.row).toEqual({ date: '2026-10-07', kind: 'closed', service: null, first_seating: null, last_seating: null,
      max_covers: null, pacing_max_covers: null, public_note: 'Private event', internal_note: null })
  })
  it('requires valid, ordered times for hours and stop_sell', () => {
    expect(buildOverride({ ...base, kind: 'hours', first: '19:00', last: '9pm' }).ok).toBe(false)
    expect(buildOverride({ ...base, kind: 'stop_sell', first: '22:00', last: '19:00' }).ok).toBe(false)
    const ok = buildOverride({ ...base, kind: 'stop_sell', first: '21:30', last: '21:30', service: 'dinner' })
    expect(ok.ok).toBe(true)
    expect(ok.row.service).toBe('dinner')
  })
  it('capacity needs at least one number, whole and not negative', () => {
    expect(buildOverride({ ...base, kind: 'capacity' }).ok).toBe(false)
    expect(buildOverride({ ...base, kind: 'capacity', maxCovers: '-3' }).ok).toBe(false)
    expect(buildOverride({ ...base, kind: 'capacity', maxCovers: '12.5' }).ok).toBe(false)
    const ok = buildOverride({ ...base, kind: 'capacity', maxCovers: '20', pacing: '' })
    expect(ok.ok).toBe(true)
    expect(ok.row.max_covers).toBe(20)
    expect(ok.row.pacing_max_covers).toBeNull()
  })
  it('a special opening needs a service and seats', () => {
    expect(buildOverride({ ...base, kind: 'hours', first: '19:00', last: '21:00', requireCapacity: true }).ok).toBe(false)
    expect(buildOverride({ ...base, kind: 'hours', first: '19:00', last: '21:00', service: 'dinner', requireCapacity: true }).ok).toBe(false)
    const ok = buildOverride({ ...base, kind: 'hours', first: '19:00', last: '21:00', service: 'dinner', maxCovers: '10', pacing: '4', requireCapacity: true })
    expect(ok.ok).toBe(true)
    expect(ok.row.max_covers).toBe(10)
    expect(ok.row.pacing_max_covers).toBe(4)
  })
  it('rejects a bad date or unknown kind and trims/limits notes', () => {
    expect(buildOverride({ ...base, date: '', kind: 'closed' }).ok).toBe(false)
    expect(buildOverride({ ...base, kind: 'nope' }).ok).toBe(false)
    expect(buildOverride({ ...base, kind: 'closed', publicNote: 'x'.repeat(500) }).row.public_note).toHaveLength(200)
  })
})

describe('buildBlock', () => {
  it('builds a valid seat block', () => {
    expect(buildBlock({ date: '2026-10-07', start: '19:00', end: '22:00', covers: '20', reason: ' Function room ' }))
      .toEqual({ ok: true, row: { date: '2026-10-07', start_time: '19:00', end_time: '22:00', covers_blocked: 20, reason: 'Function room' } })
  })
  it('rejects reversed times, bad covers, missing date', () => {
    expect(buildBlock({ date: '2026-10-07', start: '22:00', end: '19:00', covers: '5' }).ok).toBe(false)
    expect(buildBlock({ date: '2026-10-07', start: '19:00', end: '19:00', covers: '5' }).ok).toBe(false)
    expect(buildBlock({ date: '2026-10-07', start: '19:00', end: '20:00', covers: '0' }).ok).toBe(false)
    expect(buildBlock({ date: '', start: '19:00', end: '20:00', covers: '5' }).ok).toBe(false)
  })
})

describe('describeOverride / describeBlock', () => {
  it('describes each kind in plain words', () => {
    expect(describeOverride({ kind: 'closed', service: null })).toBe('Closed (all services)')
    expect(describeOverride({ kind: 'closed', service: 'dinner' })).toBe('Closed (dinner)')
    expect(describeOverride({ kind: 'hours', service: null, first_seating: '21:00', last_seating: '23:30', max_covers: null, pacing_max_covers: null })).toBe('Hours 21:00–23:30 (all services)')
    expect(describeOverride({ kind: 'capacity', service: 'dinner', max_covers: 20, pacing_max_covers: 8 })).toBe('Capacity 20 seats, 8 arrivals per slot (dinner)')
    expect(describeOverride({ kind: 'capacity', service: null, max_covers: 20, pacing_max_covers: null })).toBe('Capacity 20 seats (all services)')
    expect(describeOverride({ kind: 'stop_sell', service: null, first_seating: '21:30', last_seating: '21:30' })).toBe('Not bookable 21:30–21:30 (all services)')
  })
  it('describes a block', () => {
    expect(describeBlock({ start_time: '19:00', end_time: '22:00', covers_blocked: 20, reason: 'Function room' })).toBe('19:00–22:00: 20 seats blocked (Function room)')
    expect(describeBlock({ start_time: '19:00', end_time: '22:00', covers_blocked: 5, reason: null })).toBe('19:00–22:00: 5 seats blocked')
  })
})

describe('validateRule', () => {
  const ok = { weekday: 2, service: 'dinner', first_seating: '19:00', last_seating: '22:00', slot_minutes: 30, max_covers: 40, pacing_max_covers: 12, max_large_parties: 2 }
  it('accepts a good rule', () => { expect(validateRule(ok)).toBeNull() })
  it('rejects each bad field', () => {
    expect(validateRule({ ...ok, weekday: 7 })).toMatch(/weekday/i)
    expect(validateRule({ ...ok, service: '  ' })).toMatch(/service/i)
    expect(validateRule({ ...ok, first_seating: '7pm' })).toMatch(/times/i)
    expect(validateRule({ ...ok, first_seating: '23:00' })).toMatch(/first seating/i)
    expect(validateRule({ ...ok, slot_minutes: 2 })).toMatch(/slot length/i)
    expect(validateRule({ ...ok, max_covers: -1 })).toMatch(/seats/i)
    expect(validateRule({ ...ok, pacing_max_covers: 1.5 })).toMatch(/arrivals/i)
    expect(validateRule({ ...ok, max_large_parties: null })).toMatch(/large parties/i)
  })
})

describe('validateTurnBands', () => {
  it('accepts ordered, non-overlapping bands', () => {
    expect(validateTurnBands([{ min_guests: 1, max_guests: 2, minutes: 90 }, { min_guests: 3, max_guests: 999, minutes: 120 }])).toBeNull()
  })
  it('rejects empty, overlapping, reversed, out-of-range and non-integer bands', () => {
    expect(validateTurnBands([])).toMatch(/at least one/i)
    expect(validateTurnBands([{ min_guests: 1, max_guests: 4, minutes: 90 }, { min_guests: 4, max_guests: 8, minutes: 90 }])).toMatch(/overlap/i)
    expect(validateTurnBands([{ min_guests: 5, max_guests: 2, minutes: 90 }])).toMatch(/before/i)
    expect(validateTurnBands([{ min_guests: 1, max_guests: 2, minutes: 5 }])).toMatch(/15 and 480/)
    expect(validateTurnBands([{ min_guests: 0, max_guests: 2, minutes: 90 }])).toMatch(/start at 1/i)
    expect(validateTurnBands([{ min_guests: 1, max_guests: 2.5, minutes: 90 }])).toMatch(/whole number/i)
  })
})

describe('validateSettings', () => {
  const ok = { timezone: 'Europe/Madrid', booking_horizon_days: 60, cutoff_minutes: 120, max_party_size_online: 10, large_party_threshold: 7,
    pending_hold_hours: 24, response_sla_hours: 24, overbook_pct: 0, max_pending_per_phone: 3 }
  it('accepts good settings', () => { expect(validateSettings(ok)).toBeNull() })
  it('rejects out-of-range values and unknown timezones', () => {
    expect(validateSettings({ ...ok, booking_horizon_days: 0 })).toMatch(/horizon/i)
    expect(validateSettings({ ...ok, cutoff_minutes: -5 })).toMatch(/notice/i)
    expect(validateSettings({ ...ok, overbook_pct: 80 })).toMatch(/overbook/i)
    expect(validateSettings({ ...ok, max_pending_per_phone: 0 })).toMatch(/per phone/i)
    expect(validateSettings({ ...ok, timezone: 'Mars/Olympus' })).toMatch(/timezone/i)
    expect(validateSettings({ ...ok, response_sla_hours: 1.5 })).toMatch(/whole number/i)
  })
})

describe('booking helpers', () => {
  const b = (time, name = 'x') => ({ time, name, phone: '1', guests: 2 })
  const rows = [b('12:30'), b('19:00'), b('21:30'), b('23:00')]
  it('bookingsInWindow / bookingsOutsideWindow split by time', () => {
    expect(bookingsInWindow(rows, '19:00', '22:00').map(r => r.time)).toEqual(['19:00', '21:30'])
    expect(bookingsOutsideWindow(rows, '19:00', '22:00').map(r => r.time)).toEqual(['12:30', '23:00'])
  })
  it('peakWarning only fires when the peak exceeds the new capacity', () => {
    expect(peakWarning(30, 20)).toMatch(/30/)
    expect(peakWarning(20, 20)).toBeNull()
    expect(peakWarning(0, 5)).toBeNull()
  })
})

describe('pacingWarning', () => {
  it('is null when there is no pacing or it fits the largest party', () => {
    expect(pacingWarning(null, 8)).toBeNull()
    expect(pacingWarning(undefined, 8)).toBeNull()
    expect(pacingWarning(8, 8)).toBeNull()
    expect(pacingWarning(12, 8)).toBeNull()
  })
  it('warns with the real numbers when smaller', () => {
    expect(pacingWarning(3, 8)).toBe('Arrivals per slot (3) is smaller than your largest party (8), so bigger parties can never book.')
    expect(pacingWarning(0, 8)).toContain('(0)')
  })
})

describe('bookingsPhrase', () => {
  it('handles singular and plural', () => {
    expect(bookingsPhrase(1)).toBe('This booking stays booked.')
    expect(bookingsPhrase(3)).toBe('These 3 bookings stay booked.')
  })
})

describe('isPastDate', () => {
  it('is true only for dates before today', () => {
    expect(isPastDate('2026-09-22', '2026-09-23')).toBe(true)
    expect(isPastDate('2026-09-23', '2026-09-23')).toBe(false)
    expect(isPastDate('2026-10-01', '2026-09-23')).toBe(false)
  })
})

describe('describeRemoval', () => {
  const bk = [{ id: 1, time: '19:00', name: 'A', guests: 2, phone: '1' }]
  it('needs no warning for capacity, stop_sell, closed or no bookings', () => {
    expect(describeRemoval({ kind: 'capacity' }, bk)).toBeNull()
    expect(describeRemoval({ kind: 'stop_sell' }, bk)).toBeNull()
    expect(describeRemoval({ kind: 'closed' }, bk)).toBeNull()
    expect(describeRemoval({ kind: 'hours' }, [])).toBeNull()
  })
  it('warns when removing hours with bookings', () => {
    expect(describeRemoval({ kind: 'hours' }, bk).text).toContain('Removing this puts the day back to its normal schedule.')
  })
})

describe('capacity zero guard', () => {
  const b = { date: '2026-10-07', kind: 'capacity' }
  it('rejects 0 seats or 0 arrivals and points to Close', () => {
    const msg = 'To stop bookings for a day, use Close instead of 0.'
    expect(buildOverride({ ...b, maxCovers: '0' })).toEqual({ ok: false, error: msg })
    expect(buildOverride({ ...b, maxCovers: '20', pacing: '0' })).toEqual({ ok: false, error: msg })
    expect(buildOverride({ ...b, maxCovers: '20', pacing: '5' }).ok).toBe(true)
  })
})

describe('rulesOverlap', () => {
  const r = (id, weekday, service, first, last, active = true) => ({ id, weekday, service, first_seating: first, last_seating: last, active })
  const rules = [r(1, 3, 'dinner', '19:00', '22:00'), r(2, 4, 'dinner', '19:00', '22:00')]
  it('finds an overlapping active rule on the same weekday', () => {
    expect(rulesOverlap(rules, r(null, 3, 'lunch', '18:00', '20:00')).other.service).toBe('dinner')
    expect(rulesOverlap(rules, r(null, 3, 'lunch', '22:00', '23:00'))).not.toBeNull()
  })
  it('allows other days, disjoint windows, itself, inactive rules', () => {
    expect(rulesOverlap(rules, r(null, 3, 'lunch', '12:00', '14:00'))).toBeNull()
    expect(rulesOverlap(rules, r(null, 2, 'lunch', '18:00', '20:00'))).toBeNull()
    expect(rulesOverlap(rules, r(1, 3, 'dinner', '19:00', '22:00'))).toBeNull()
    expect(rulesOverlap([r(1, 3, 'dinner', '19:00', '22:00', false)], r(null, 3, 'lunch', '18:00', '20:00'))).toBeNull()
  })
  it('ignores a same-named rule as an overlap (duplicates are handled separately)', () => {
    expect(rulesOverlap(rules, r(null, 3, 'Dinner', '19:00', '22:00'))).toBeNull()
  })
})

describe('todayIn', () => {
  it('uses the restaurant timezone around midnight', () => {
    const now = new Date('2026-10-07T23:30:00Z')
    expect(todayIn('Europe/Madrid', now)).toBe('2026-10-08')
    expect(todayIn('America/New_York', now)).toBe('2026-10-07')
  })
  it('falls back to a local date for an invalid timezone', () => {
    expect(todayIn('Nope/Nowhere', new Date('2026-10-07T12:00:00Z'))).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })
})

describe('turnMinutesFor', () => {
  const bands = [
    { min_guests: 1, max_guests: 2, minutes: 90 },
    { min_guests: 3, max_guests: 4, minutes: 105 },
    { min_guests: 5, max_guests: 6, minutes: 120 },
    { min_guests: 7, max_guests: 999, minutes: 150 },
  ]
  it('picks the band containing the party size', () => {
    expect(turnMinutesFor(2, bands)).toBe(90)
    expect(turnMinutesFor(4, bands)).toBe(105)
    expect(turnMinutesFor(10, bands)).toBe(150)
  })
  it('falls back to 120 minutes when no band matches or bands are empty', () => {
    expect(turnMinutesFor(2, [])).toBe(120)
    expect(turnMinutesFor(2, null)).toBe(120)
    const gap = [{ min_guests: 1, max_guests: 2, minutes: 90 }, { min_guests: 5, max_guests: 6, minutes: 120 }]
    expect(turnMinutesFor(3, gap)).toBe(120) // 3 falls in neither band
  })
})

describe('tableConflicts', () => {
  const b = (id, tableId, start, end) => ({ id, table_id: tableId, startMinutes: start, endMinutes: end })
  it('finds other bookings on the same table whose window overlaps', () => {
    const bookings = [b('a', 't1', 1140, 1230), b('b', 't1', 1200, 1290), b('c', 't1', 1260, 1350), b('d', 't2', 1140, 1230)]
    const hits = tableConflicts(bookings, 't1', 1140, 1230, 'a')
    expect(hits.map(x => x.id)).toEqual(['b'])
  })
  it('excludes the booking itself and returns [] with no table assigned', () => {
    const bookings = [b('a', 't1', 1140, 1230)]
    expect(tableConflicts(bookings, 't1', 1140, 1230, 'a')).toEqual([])
    expect(tableConflicts(bookings, null, 1140, 1230, 'x')).toEqual([])
  })
  it('adjacent (touching, not overlapping) windows are not conflicts', () => {
    const bookings = [b('a', 't1', 1140, 1230)]
    expect(tableConflicts(bookings, 't1', 1230, 1290, 'b')).toEqual([])
    expect(tableConflicts(bookings, 't1', 1050, 1140, 'b')).toEqual([])
  })
})
