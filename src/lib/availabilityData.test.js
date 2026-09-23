import { describe, it, expect } from 'vitest'
import { fetchAvailability, unavailableKind } from './availabilityData.js'

describe('fetchAvailability', () => {
  it('calls get_availability with the right parameters and returns rows', async () => {
    let seen
    const client = {
      rpc(name, params) {
        seen = { name, params }
        return Promise.resolve({
          data: [{ slot: '19:00', available: true, reason: null }],
          error: null,
        })
      },
    }
    const rows = await fetchAvailability(client, '2026-10-01', 4, ['19:00'])
    expect(seen).toEqual({
      name: 'get_availability',
      params: { p_date: '2026-10-01', p_guests: 4, p_slots: ['19:00'] },
    })
    expect(rows).toEqual([{ slot: '19:00', available: true, reason: null }])
  })

  it('skips the network call and returns [] when there are no slots', async () => {
    const client = { rpc() { throw new Error('should not be called') } }
    expect(await fetchAvailability(client, '2026-10-01', 2, [])).toEqual([])
    expect(await fetchAvailability(client, '2026-10-01', 2, null)).toEqual([])
  })

  it('returns [] instead of null when data is null', async () => {
    const client = { rpc: () => Promise.resolve({ data: null, error: null }) }
    expect(await fetchAvailability(client, '2026-10-01', 2, ['19:00'])).toEqual([])
  })

  it('throws when the rpc errors', async () => {
    const client = { rpc: () => Promise.resolve({ data: null, error: new Error('boom') }) }
    await expect(fetchAvailability(client, '2026-10-01', 2, ['19:00'])).rejects.toThrow('boom')
  })
})

describe('unavailableKind', () => {
  it('returns null when the slot is available', () => {
    expect(unavailableKind(null)).toBeNull()
  })
  it('treats capacity-style reasons as "full"', () => {
    expect(unavailableKind('full')).toBe('full')
    expect(unavailableKind('pacing')).toBe('full')
    expect(unavailableKind('large_parties')).toBe('full')
  })
  it('treats time-window/policy reasons as "unavailable"', () => {
    expect(unavailableKind('too_soon')).toBe('unavailable')
    expect(unavailableKind('too_far')).toBe('unavailable')
    expect(unavailableKind('party_too_large')).toBe('unavailable')
  })
})
