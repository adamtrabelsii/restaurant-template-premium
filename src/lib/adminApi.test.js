import { describe, it, expect, vi } from 'vitest'
import { decideReservation, describeDecision, waitingLabel, ageLevel, countOpenRequests, notifyRequestsChanged, REQUESTS_CHANGED_EVENT } from './adminApi.js'

const ID = '11111111-2222-3333-4444-555555555555'
const client = (token = 'tok') => ({
  auth: { getSession: () => Promise.resolve({ data: { session: token ? { access_token: token } : null } }) },
})

describe('decideReservation', () => {
  it('POSTs id/action/reason with the session token', async () => {
    const fetchImpl = vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ ok: true, status: 'confirmed', emailed: true }) }))
    const out = await decideReservation(client(), ID, 'approve', undefined, fetchImpl)
    const [url, init] = fetchImpl.mock.calls[0]
    expect(url).toBe('/api/reservation-decision')
    expect(init.method).toBe('POST')
    expect(init.headers.Authorization).toBe('Bearer tok')
    expect(JSON.parse(init.body)).toEqual({ id: ID, action: 'approve', reason: undefined })
    expect(out).toEqual({ ok: true, status: 'confirmed', emailed: true })
  })
  it('returns an unauthorized result when there is no session, without calling the API', async () => {
    const fetchImpl = vi.fn()
    const out = await decideReservation(client(null), ID, 'approve', undefined, fetchImpl)
    expect(out).toEqual({ ok: false, error: 'unauthorized' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })
  it('passes API error bodies through and survives non-JSON responses and network errors', async () => {
    const f1 = () => Promise.resolve({ ok: false, status: 409, json: () => Promise.resolve({ ok: false, error: 'not_pending' }) })
    expect(await decideReservation(client(), ID, 'approve', undefined, f1)).toEqual({ ok: false, error: 'not_pending' })
    const f2 = () => Promise.resolve({ ok: false, status: 502, json: () => Promise.reject(new Error('html')) })
    expect(await decideReservation(client(), ID, 'approve', undefined, f2)).toEqual({ ok: false, error: 'server_error' })
    const f3 = () => Promise.reject(new Error('offline'))
    expect(await decideReservation(client(), ID, 'approve', undefined, f3)).toEqual({ ok: false, error: 'network' })
  })
})

describe('describeDecision', () => {
  const r = { name: 'Ana', phone: '+34 600' }
  it('confirms and mentions the email when sent', () => {
    expect(describeDecision('approve', { ok: true, emailed: true }, r)).toContain('emailed')
  })
  it('tells the manager to call when there is no email', () => {
    const m = describeDecision('approve', { ok: true, emailed: false }, r)
    expect(m).toContain('+34 600')
    expect(m.toLowerCase()).toContain('call')
  })
  it('says why no email went out', () => {
    expect(describeDecision('approve', { ok: true, emailed: false, emailIssue: 'no_email' }, r)).toBe('Approved. No email on file: call Ana at +34 600.')
    expect(describeDecision('decline', { ok: true, emailed: false, emailIssue: 'send_failed' }, r)).toBe('Declined. The email could not be sent: call Ana at +34 600.')
  })
  it('explains a past booking time', () => {
    expect(describeDecision('approve', { ok: false, error: 'past_slot' }, r).toLowerCase()).toContain('already passed')
  })
  it('explains known errors', () => {
    expect(describeDecision('approve', { ok: false, error: 'not_pending' }, r).toLowerCase()).toContain('already')
    expect(describeDecision('approve', { ok: false, error: 'lapsed' }, r).toLowerCase()).toContain('expired')
    expect(describeDecision('approve', { ok: false, error: 'unauthorized' }, r).toLowerCase()).toContain('log in')
    expect(describeDecision('approve', { ok: false, error: 'network' }, r).toLowerCase()).toContain('connection')
    expect(describeDecision('approve', { ok: false, error: 'server_error' }, r).toLowerCase()).toContain('went wrong')
  })
})

describe('waitingLabel / ageLevel', () => {
  const now = new Date('2026-10-01T12:00:00Z').getTime()
  it('formats minutes, hours and days', () => {
    expect(waitingLabel('2026-10-01T11:50:00Z', now)).toBe('waiting 10 min')
    expect(waitingLabel('2026-10-01T09:00:00Z', now)).toBe('waiting 3 h')
    expect(waitingLabel('2026-09-29T12:00:00Z', now)).toBe('waiting 2 d')
    expect(waitingLabel('2026-10-01T11:59:40Z', now)).toBe('waiting <1 min')
  })
  it('flags ageing relative to the hold time', () => {
    expect(ageLevel('2026-10-01T11:00:00Z', 24, now)).toBe('ok')     // 1 h of 24
    expect(ageLevel('2026-10-01T00:00:00Z', 24, now)).toBe('warn')   // 12 h = 50%
    expect(ageLevel('2026-09-30T16:00:00Z', 24, now)).toBe('urgent') // 20 h > 80%
  })
})

function fakeCount({ settings = { pending_hold_hours: 12 }, count = 5, error = null, throws = false } = {}) {
  const calls = []
  const c = {
    calls,
    from(table) {
      calls.push(['from', table])
      if (throws) throw new Error('boom')
      if (table === 'settings') {
        return { select: (cols) => { calls.push(['select', cols]); return { maybeSingle: () => Promise.resolve({ data: settings }) } } }
      }
      const q = {
        select: (cols, opts) => { calls.push(['select', cols, opts]); return q },
        eq: (col, val) => { calls.push(['eq', col, val]); return q },
        gt: (col, val) => { calls.push(['gt', col, val]); return Promise.resolve({ count, error }) },
      }
      return q
    },
  }
  return c
}

describe('countOpenRequests', () => {
  const now = new Date('2026-10-01T12:00:00Z').getTime()
  it('counts pending rows newer than the hold cutoff', async () => {
    const c = fakeCount()
    expect(await countOpenRequests(c, now)).toBe(5)
    expect(c.calls).toContainEqual(['from', 'reservations'])
    expect(c.calls).toContainEqual(['select', 'id', { count: 'exact', head: true }])
    expect(c.calls).toContainEqual(['eq', 'status', 'pending'])
    expect(c.calls).toContainEqual(['gt', 'created_at', new Date(now - 12 * 3600 * 1000).toISOString()])
  })
  it('defaults to 24 hours when settings are missing', async () => {
    const c = fakeCount({ settings: null })
    await countOpenRequests(c, now)
    expect(c.calls).toContainEqual(['gt', 'created_at', new Date(now - 24 * 3600 * 1000).toISOString()])
  })
  it('returns 0 on error or exception', async () => {
    expect(await countOpenRequests(fakeCount({ error: { message: 'x' }, count: null }), now)).toBe(0)
    expect(await countOpenRequests(fakeCount({ throws: true }), now)).toBe(0)
  })
})

describe('notifyRequestsChanged', () => {
  it('does nothing without window', () => {
    expect(() => notifyRequestsChanged()).not.toThrow()
  })
  it('dispatches the event when window exists', () => {
    const dispatchEvent = vi.fn()
    globalThis.window = { dispatchEvent }
    try {
      notifyRequestsChanged()
    } finally {
      delete globalThis.window
    }
    expect(dispatchEvent).toHaveBeenCalledTimes(1)
    expect(dispatchEvent.mock.calls[0][0].type).toBe(REQUESTS_CHANGED_EVENT)
  })
})
