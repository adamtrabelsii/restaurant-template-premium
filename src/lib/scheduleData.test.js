import { describe, it, expect, vi } from 'vitest'
import { fetchScheduleRules } from './scheduleData.js'

// Minimal stand-in for the subset of the supabase-js query builder this
// module actually calls: .from(table).select('*').eq(col, val)
function makeFakeClient({ rules, overrides }) {
  return {
    from(table) {
      return {
        select() {
          return {
            eq(col, val) {
              if (table === 'service_rules') {
                return Promise.resolve({ data: rules, error: null })
              }
              if (table === 'date_overrides') {
                expect(col).toBe('date')
                expect(val).toBe('2026-09-22')
                return Promise.resolve({ data: overrides, error: null })
              }
              throw new Error(`unexpected table: ${table}`)
            },
          }
        },
      }
    },
  }
}

describe('fetchScheduleRules', () => {
  it('returns rules and overrides for the given date', async () => {
    const client = makeFakeClient({
      rules: [{ weekday: 2, service: 'dinner', first_seating: '19:00', last_seating: '22:00', slot_minutes: 30, active: true }],
      overrides: [{ date: '2026-09-22', kind: 'closed' }],
    })
    const result = await fetchScheduleRules(client, '2026-09-22')
    expect(result.rules).toHaveLength(1)
    expect(result.overrides).toHaveLength(1)
    expect(result.overrides[0].kind).toBe('closed')
  })

  it('returns empty arrays, not null/undefined, when there is no data', async () => {
    const client = makeFakeClient({ rules: null, overrides: null })
    const result = await fetchScheduleRules(client, '2026-09-22')
    expect(result.rules).toEqual([])
    expect(result.overrides).toEqual([])
  })

  it('throws if the rules query errors', async () => {
    const client = {
      from(table) {
        return {
          select: () => ({
            eq: () => table === 'service_rules'
              ? Promise.resolve({ data: null, error: new Error('boom') })
              : Promise.resolve({ data: [], error: null }),
          }),
        }
      },
    }
    await expect(fetchScheduleRules(client, '2026-09-22')).rejects.toThrow('boom')
  })
})
