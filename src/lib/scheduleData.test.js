import { describe, it, expect } from 'vitest'
import { fetchPublicSchedule, fetchPublicSettings } from './scheduleData.js'

describe('fetchPublicSchedule', () => {
  it('calls the public RPC and returns services and note', async () => {
    let seen
    const client = { rpc(name, params) { seen = { name, params }; return Promise.resolve({ data: { services: [{ service: 'dinner', first_seating: '19:00', last_seating: '22:00', slot_minutes: 30 }], note: 'Hi' }, error: null }) } }
    const out = await fetchPublicSchedule(client, '2026-10-07')
    expect(seen).toEqual({ name: 'get_public_schedule', params: { p_date: '2026-10-07' } })
    expect(out.services).toHaveLength(1)
    expect(out.note).toBe('Hi')
  })
  it('defaults to no services and no note when data is missing', async () => {
    const client = { rpc: () => Promise.resolve({ data: null, error: null }) }
    expect(await fetchPublicSchedule(client, '2026-10-07')).toEqual({ services: [], note: null })
  })
  it('throws when the rpc errors', async () => {
    const client = { rpc: () => Promise.resolve({ data: null, error: new Error('boom') }) }
    await expect(fetchPublicSchedule(client, '2026-10-07')).rejects.toThrow('boom')
  })
})

describe('fetchPublicSettings', () => {
  it('returns the settings object, or defaults when missing', async () => {
    expect(await fetchPublicSettings({ rpc: () => Promise.resolve({ data: { response_sla_hours: 12, max_party_size_online: 8, booking_horizon_days: 30 }, error: null }) }))
      .toEqual({ response_sla_hours: 12, max_party_size_online: 8, booking_horizon_days: 30 })
    expect(await fetchPublicSettings({ rpc: () => Promise.resolve({ data: null, error: null }) }))
      .toEqual({ response_sla_hours: 24, max_party_size_online: 10, booking_horizon_days: 60 })
  })
  it('falls back to defaults when the rpc errors (the site must still work)', async () => {
    expect(await fetchPublicSettings({ rpc: () => Promise.resolve({ data: null, error: new Error('x') }) }))
      .toEqual({ response_sla_hours: 24, max_party_size_online: 10, booking_horizon_days: 60 })
  })
})
