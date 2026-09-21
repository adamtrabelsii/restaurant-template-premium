import { describe, it, expect } from 'vitest'
import { generateSlots, slotsForDate } from './schedule.js'

describe('generateSlots', () => {
  it('generates 30-minute slots inclusive of both ends', () => {
    expect(generateSlots('19:00', '22:00', 30)).toEqual([
      '19:00', '19:30', '20:00', '20:30', '21:00', '21:30', '22:00',
    ])
  })

  it('matches the current Sunday lunch window', () => {
    expect(generateSlots('13:00', '15:30', 30)).toEqual([
      '13:00', '13:30', '14:00', '14:30', '15:00', '15:30',
    ])
  })

  it('returns a single slot when first and last seating are equal', () => {
    expect(generateSlots('21:00', '21:00', 30)).toEqual(['21:00'])
  })

  it('throws an error if slotMinutes is zero', () => {
    expect(() => generateSlots('19:00', '22:00', 0)).toThrow()
  })

  it('throws an error if slotMinutes is negative', () => {
    expect(() => generateSlots('19:00', '22:00', -30)).toThrow()
  })
})

describe('slotsForDate', () => {
  // weekday mapping matches JS Date#getDay(): 0=Sunday..6=Saturday
  const rules = [
    { weekday: 0, service: 'lunch', first_seating: '13:00', last_seating: '15:30', slot_minutes: 30, active: true },
    { weekday: 2, service: 'dinner', first_seating: '19:00', last_seating: '22:00', slot_minutes: 30, active: true },
    { weekday: 3, service: 'dinner', first_seating: '19:00', last_seating: '22:00', slot_minutes: 30, active: true },
    { weekday: 4, service: 'dinner', first_seating: '19:00', last_seating: '22:00', slot_minutes: 30, active: true },
    { weekday: 5, service: 'dinner', first_seating: '19:00', last_seating: '22:00', slot_minutes: 30, active: true },
    { weekday: 6, service: 'dinner', first_seating: '19:00', last_seating: '22:00', slot_minutes: 30, active: true },
    // no row for weekday 1 (Monday) — absence means closed
  ]

  it('returns null for a day with no rules (Monday, closed)', () => {
    // 2026-09-21 is a Monday
    expect(slotsForDate('2026-09-21', rules, [])).toBeNull()
  })

  it('returns Sunday lunch slots for a Sunday', () => {
    // 2026-09-20 is a Sunday
    expect(slotsForDate('2026-09-20', rules, [])).toEqual([
      '13:00', '13:30', '14:00', '14:30', '15:00', '15:30',
    ])
  })

  it('returns dinner slots for a Tuesday', () => {
    // 2026-09-22 is a Tuesday
    expect(slotsForDate('2026-09-22', rules, [])).toEqual([
      '19:00', '19:30', '20:00', '20:30', '21:00', '21:30', '22:00',
    ])
  })

  it('ignores inactive rules', () => {
    const inactiveRules = rules.map(r => r.weekday === 2 ? { ...r, active: false } : r)
    expect(slotsForDate('2026-09-22', inactiveRules, [])).toBeNull()
  })

  it('a closed override beats a normally-open weekday', () => {
    const overrides = [{ date: '2026-09-22', kind: 'closed' }]
    expect(slotsForDate('2026-09-22', rules, overrides)).toBeNull()
  })

  it('an hours override replaces the normal seating window', () => {
    // New Year's Eve: one late seating instead of the normal dinner run
    const overrides = [{ date: '2026-12-31', kind: 'hours', first_seating: '21:00', last_seating: '21:00' }]
    // 2026-12-31 is a Thursday, normally dinner 19:00-22:00
    expect(slotsForDate('2026-12-31', rules, overrides)).toEqual(['21:00'])
  })

  it('an override for a different date does not apply', () => {
    const overrides = [{ date: '2026-09-23', kind: 'closed' }]
    expect(slotsForDate('2026-09-22', rules, overrides)).toEqual([
      '19:00', '19:30', '20:00', '20:30', '21:00', '21:30', '22:00',
    ])
  })

  it('throws if a hours override is missing first_seating', () => {
    const overrides = [{ date: '2026-09-22', kind: 'hours', last_seating: '21:00' }]
    expect(() => slotsForDate('2026-09-22', rules, overrides)).toThrow()
  })

  it('throws if a hours override is missing last_seating', () => {
    const overrides = [{ date: '2026-09-22', kind: 'hours', first_seating: '19:00' }]
    expect(() => slotsForDate('2026-09-22', rules, overrides)).toThrow()
  })
})
