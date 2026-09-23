import { describe, it, expect, vi } from 'vitest'
import { createExpireHandler } from './expireHandler.js'

function makeRes() {
  const res = { statusCode: 200, body: undefined }
  res.status = (c) => { res.statusCode = c; return res }
  res.json = (b) => { res.body = b; return res }
  return res
}
const future = '2999-01-01'
const past = '2000-01-01'
function deps({ rows = [], rpcError = null, secret = 's3cret', sendImpl } = {}) {
  const send = vi.fn(sendImpl || (() => Promise.resolve({ id: 'e' })))
  return {
    send,
    supabase: { rpc: vi.fn(() => Promise.resolve({ data: rows, error: rpcError })) },
    resend: { emails: { send } },
    env: { CRON_SECRET: secret, RESEND_FROM_EMAIL: 'ARDOR <x@resend.dev>' },
  }
}
const req = (over = {}) => ({ method: 'GET', headers: { authorization: 'Bearer s3cret' }, ...over })

describe('expire handler', () => {
  it('fails closed (500) when CRON_SECRET is not configured', async () => {
    const d = deps({ secret: '' }); const res = makeRes()
    await createExpireHandler(d)(req({ headers: { authorization: 'Bearer ' } }), res)
    expect(res.statusCode).toBe(500)
    expect(d.supabase.rpc).not.toHaveBeenCalled()
  })
  it('rejects a wrong or missing secret with 401', async () => {
    for (const headers of [{}, { authorization: 'Bearer nope' }]) {
      const d = deps(); const res = makeRes()
      await createExpireHandler(d)(req({ headers }), res)
      expect(res.statusCode).toBe(401)
      expect(d.supabase.rpc).not.toHaveBeenCalled()
    }
  })
  it('rejects a token of a different length and one of equal length but different value', async () => {
    for (const authorization of ['Bearer s3cret-longer', 'Bearer s3cre', 'Bearer s3crex']) {
      const d = deps(); const res = makeRes()
      await createExpireHandler(d)(req({ headers: { authorization } }), res)
      expect(res.statusCode).toBe(401)
      expect(d.supabase.rpc).not.toHaveBeenCalled()
    }
  })
  it('rejects methods other than GET/POST', async () => {
    const d = deps(); const res = makeRes()
    await createExpireHandler(d)(req({ method: 'DELETE' }), res)
    expect(res.statusCode).toBe(405)
  })
  it('expires rows and emails only guests with an email and a date that has not passed', async () => {
    const rows = [
      { name: 'A', email: 'a@x.co', date: future, time: '20:00', guests: 2, locale: 'en' },
      { name: 'B', email: null, date: future, time: '20:00', guests: 2, locale: 'en' },
      { name: 'C', email: 'c@x.co', date: past, time: '20:00', guests: 2, locale: 'en' },
    ]
    const d = deps({ rows }); const res = makeRes()
    await createExpireHandler(d)(req(), res)
    expect(d.supabase.rpc).toHaveBeenCalledWith('expire_pending_reservations')
    expect(d.send).toHaveBeenCalledTimes(1)
    expect(d.send.mock.calls[0][0].to).toBe('a@x.co')
    expect(res.statusCode).toBe(200)
    expect(res.body).toEqual({ ok: true, expired: 3, emailed: 1 })
  })
  it('keeps going and counts only successful emails when one send fails', async () => {
    const rows = [
      { name: 'A', email: 'a@x.co', date: future, time: '20:00', guests: 2, locale: 'en' },
      { name: 'B', email: 'b@x.co', date: future, time: '20:00', guests: 2, locale: 'es' },
    ]
    let i = 0
    const d = deps({ rows, sendImpl: () => (i++ === 0 ? Promise.reject(new Error('x')) : Promise.resolve({ id: 'ok' })) })
    const res = makeRes()
    await createExpireHandler(d)(req(), res)
    expect(res.body).toEqual({ ok: true, expired: 2, emailed: 1 })
  })
  it('returns 500 when the rpc fails', async () => {
    const d = deps({ rpcError: { message: 'boom' } }); const res = makeRes()
    await createExpireHandler(d)(req(), res)
    expect(res.statusCode).toBe(500)
  })
})
