// api/_lib/expireHandler.js
//
// GET|POST /api/cron/expire-pending, called daily by Vercel Cron (vercel.json).
// Vercel sends `Authorization: Bearer <CRON_SECRET>` when CRON_SECRET is set.
// Marks stale pending requests as expired (seats were already released by the
// database) and emails guests who left an email and whose date has not passed.

import { timingSafeEqual } from 'node:crypto'
import { guestExpiredEmail } from './emailTemplates.js'

function tokenMatches(header, secret) {
  const given = Buffer.from(String(header || ''))
  const expected = Buffer.from(`Bearer ${secret}`)
  return given.length === expected.length && timingSafeEqual(given, expected)
}

export function createExpireHandler({ supabase, resend, env }) {
  return async function handler(req, res) {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.status(405).json({ ok: false, error: 'method_not_allowed' })
      return
    }
    // Fail closed: without a configured secret anyone could trigger this.
    if (!env.CRON_SECRET) {
      res.status(500).json({ ok: false, error: 'cron_not_configured' })
      return
    }
    if (!tokenMatches(req.headers?.authorization, env.CRON_SECRET)) {
      res.status(401).json({ ok: false, error: 'unauthorized' })
      return
    }

    try {
      const { data, error } = await supabase.rpc('expire_pending_reservations')
      if (error) {
        console.error('expire_pending_reservations failed', error)
        res.status(500).json({ ok: false, error: 'server_error' })
        return
      }
      const rows = data || []
      const today = new Date().toISOString().slice(0, 10)
      let emailed = 0
      for (const row of rows) {
        if (!row.email || row.date < today) continue
        try {
          const mail = guestExpiredEmail(row.locale, row)
          await resend.emails.send({ from: env.RESEND_FROM_EMAIL, to: row.email, subject: mail.subject, text: mail.text })
          emailed += 1
        } catch (err) {
          console.error('expiry email failed', err)
        }
      }
      res.status(200).json({ ok: true, expired: rows.length, emailed })
    } catch (err) {
      console.error('expire-pending failed', err)
      res.status(500).json({ ok: false, error: 'server_error' })
    }
  }
}
