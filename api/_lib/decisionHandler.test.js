import { describe, it, expect, vi } from 'vitest'
import { createDecisionHandler } from './decisionHandler.js'

const ID = '11111111-2222-3333-4444-555555555555'
const baseRow = { id: ID, name: 'Ana', date: '2026-10-07', time: '20:00', guests: 2, phone: '+34600000001', email: 'ana@example.com', locale: 'en', status: 'confirmed', decline_reason: null }

function makeRes() {
  const res = { statusCode: 200, body: undefined }
  res.status = (c) => { res.statusCode = c; return res }
  res.json = (b) => { res.body = b; return res }
  return res
}
function makeDeps({ user = { id: 'u1' }, authError = null, rpc, sendImpl } = {}) {
  const send = vi.fn(sendImpl || (() => Promise.resolve({ id: 'e1' })))
  return {
    send,
    supabase: {
      auth: { getUser: vi.fn(() => Promise.resolve({ data: { user }, error: authError })) },
      rpc: vi.fn(rpc || (() => Promise.resolve({ data: baseRow, error: null }))),
    },
    resend: { emails: { send } },
    env: { RESEND_FROM_EMAIL: 'ARDOR <x@resend.dev>' },
  }
}
const req = (over = {}) => ({ method: 'POST', headers: { authorization: 'Bearer tok' }, body: { id: ID, action: 'approve' }, ...over })

describe('decision handler', () => {
  it('rejects non-POST with 405', async () => {
    const deps = makeDeps(); const res = makeRes()
    await createDecisionHandler(deps)(req({ method: 'GET' }), res)
    expect(res.statusCode).toBe(405)
  })
  it('rejects a missing bearer token with 401 and never calls the database', async () => {
    const deps = makeDeps(); const res = makeRes()
    await createDecisionHandler(deps)(req({ headers: {} }), res)
    expect(res.statusCode).toBe(401)
    expect(deps.supabase.rpc).not.toHaveBeenCalled()
  })
  it('rejects an invalid token with 401', async () => {
    const deps = makeDeps({ user: null, authError: new Error('bad jwt') }); const res = makeRes()
    await createDecisionHandler(deps)(req(), res)
    expect(res.statusCode).toBe(401)
    expect(deps.supabase.rpc).not.toHaveBeenCalled()
  })
  it('rejects a malformed id or action with 400', async () => {
    for (const body of [{ id: 'nope', action: 'approve' }, { id: ID, action: 'delete' }, { action: 'approve' }]) {
      const deps = makeDeps(); const res = makeRes()
      await createDecisionHandler(deps)(req({ body }), res)
      expect(res.statusCode).toBe(400)
      expect(deps.supabase.rpc).not.toHaveBeenCalled()
    }
  })
  it('approves: calls the rpc, emails the guest a confirmation, returns ok + emailed', async () => {
    const deps = makeDeps(); const res = makeRes()
    await createDecisionHandler(deps)(req(), res)
    expect(deps.supabase.rpc).toHaveBeenCalledWith('decide_reservation', { p_id: ID, p_action: 'approve', p_reason: null })
    expect(deps.send).toHaveBeenCalledTimes(1)
    expect(deps.send.mock.calls[0][0].to).toBe('ana@example.com')
    expect(deps.send.mock.calls[0][0].subject.toLowerCase()).toContain('confirmed')
    expect(res.statusCode).toBe(200)
    expect(res.body).toEqual({ ok: true, status: 'confirmed', emailed: true })
  })
  it('declines: passes the reason and emails a decline', async () => {
    const deps = makeDeps({ rpc: () => Promise.resolve({ data: { ...baseRow, status: 'declined', decline_reason: 'Full that night' }, error: null }) })
    const res = makeRes()
    await createDecisionHandler(deps)(req({ body: { id: ID, action: 'decline', reason: 'Full that night' } }), res)
    expect(deps.supabase.rpc).toHaveBeenCalledWith('decide_reservation', { p_id: ID, p_action: 'decline', p_reason: 'Full that night' })
    expect(deps.send.mock.calls[0][0].text).toContain('Full that night')
    expect(res.body).toEqual({ ok: true, status: 'declined', emailed: true })
  })
  it('does not email when the guest left no email, and says so', async () => {
    const deps = makeDeps({ rpc: () => Promise.resolve({ data: { ...baseRow, email: null }, error: null }) }); const res = makeRes()
    await createDecisionHandler(deps)(req(), res)
    expect(deps.send).not.toHaveBeenCalled()
    expect(res.body).toEqual({ ok: true, status: 'confirmed', emailed: false, emailIssue: 'no_email' })
  })
  it('still succeeds (emailed:false) if the email provider fails', async () => {
    const deps = makeDeps({ sendImpl: () => Promise.reject(new Error('resend down')) }); const res = makeRes()
    await createDecisionHandler(deps)(req(), res)
    expect(res.statusCode).toBe(200)
    expect(res.body).toEqual({ ok: true, status: 'confirmed', emailed: false, emailIssue: 'send_failed' })
  })
  it('maps database errors to HTTP codes', async () => {
    const cases = [['not_found', 404], ['not_pending', 409], ['lapsed', 409], ['past_slot', 409],['invalid_action', 400], ['something else', 500]]
    for (const [message, code] of cases) {
      const deps = makeDeps({ rpc: () => Promise.resolve({ data: null, error: { message } }) }); const res = makeRes()
      await createDecisionHandler(deps)(req(), res)
      expect(res.statusCode).toBe(code)
      expect(res.body.ok).toBe(false)
      expect(res.body.error).toBe(code === 500 ? 'server_error' : message)
    }
  })
})
