import { describe, it, expect } from 'vitest'
import { generateSlots, slotsFromServices, describeHours, toMinutes, toHHMM } from './schedule.js'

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

describe('slotsFromServices', () => {
  const dinner = { service: 'dinner', first_seating: '19:00', last_seating: '21:00', slot_minutes: 30 }
  const lunch = { service: 'lunch', first_seating: '13:00', last_seating: '14:00', slot_minutes: 30 }
  it('returns null when nothing is open', () => {
    expect(slotsFromServices([])).toBeNull()
    expect(slotsFromServices(null)).toBeNull()
  })
  it('generates the slots of one service', () => {
    expect(slotsFromServices([dinner])).toEqual(['19:00', '19:30', '20:00', '20:30', '21:00'])
  })
  it('merges several services, sorted, without duplicates', () => {
    expect(slotsFromServices([dinner, lunch])).toEqual(['13:00', '13:30', '14:00', '19:00', '19:30', '20:00', '20:30', '21:00'])
    expect(slotsFromServices([dinner, { ...dinner }])).toEqual(['19:00', '19:30', '20:00', '20:30', '21:00'])
  })
})

describe('describeHours', () => {
  it('joins the windows of each service', () => {
    expect(describeHours([{ first_seating: '13:00', last_seating: '15:30' }, { first_seating: '19:00', last_seating: '22:00' }]))
      .toBe('13:00–15:30 · 19:00–22:00')
  })
  it('lists each distinct window once', () => {
    const w = { first_seating: '12:00', last_seating: '14:00' }
    expect(describeHours([w, { ...w }, { first_seating: '19:00', last_seating: '22:00' }])).toBe('12:00–14:00 · 19:00–22:00')
    expect(describeHours([w, { ...w }])).toBe('12:00–14:00')
  })
  it('returns an empty string for nothing open', () => {
    expect(describeHours([])).toBe('')
    expect(describeHours(null)).toBe('')
  })
})

describe('toMinutes / toHHMM', () => {
  it('toMinutes converts HH:MM to minutes since midnight', () => {
    expect(toMinutes('00:00')).toBe(0)
    expect(toMinutes('09:30')).toBe(570)
    expect(toMinutes('23:59')).toBe(1439)
  })
  it('toHHMM converts minutes since midnight to HH:MM', () => {
    expect(toHHMM(0)).toBe('00:00')
    expect(toHHMM(570)).toBe('09:30')
    expect(toHHMM(1439)).toBe('23:59')
  })
  it('round-trips', () => {
    expect(toHHMM(toMinutes('14:45'))).toBe('14:45')
  })
})
