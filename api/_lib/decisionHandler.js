// api/_lib/decisionHandler.js
//
// POST /api/reservation-decision  { id, action: 'approve'|'decline', reason? }
// Header: Authorization: Bearer <Supabase access token of the logged-in admin>
//
// Built with injected dependencies so it can be unit-tested with fakes.
// The admin is any authenticated Supabase user (single trusted staff account).
// The status change itself happens in the Postgres function decide_reservation;
// this layer authenticates, validates input, and emails the guest.

import { guestConfirmedEmail, guestDeclinedEmail } from './emailTemplates.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DB_ERRORS = { not_found: 404, not_pending: 409, lapsed: 409, past_slot: 409,invalid_action: 400 }

export function createDecisionHandler({ supabase, resend, env }) {
  return async function handler(req, res) {
    if (req.method !== 'POST') {
      res.status(405).json({ ok: false, error: 'method_not_allowed' })
      return
    }

    try {
      const auth = String(req.headers?.authorization || '')
      const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
      if (!token) {
        res.status(401).json({ ok: false, error: 'unauthorized' })
        return
      }
      const { data, error: authError } = await supabase.auth.getUser(token)
      if (authError || !data?.user) {
        res.status(401).json({ ok: false, error: 'unauthorized' })
        return
      }

      const { id, action, reason } = req.body || {}
      if (typeof id !== 'string' || !UUID_RE.test(id) || (action !== 'approve' && action !== 'decline')) {
        res.status(400).json({ ok: false, error: 'invalid' })
        return
      }
      const cleanReason = action === 'decline' && typeof reason === 'string'
        ? reason.replace(/[\r\n]+/g, ' ').trim().slice(0, 500)
        : ''

      const { data: row, error: rpcError } = await supabase.rpc('decide_reservation', {
        p_id: id,
        p_action: action,
        p_reason: cleanReason || null,
      })
      if (rpcError) {
        const code = DB_ERRORS[rpcError.message]
        if (code) {
          res.status(code).json({ ok: false, error: rpcError.message })
          return
        }
        console.error('decide_reservation failed', rpcError)
        res.status(500).json({ ok: false, error: 'server_error' })
        return
      }

      // The decision is saved; an email failure must never undo or hide it.
      let emailed = false
      let emailIssue = 'no_email'
      if (row?.email) {
        emailIssue = 'send_failed'
        try {
          const mail = action === 'approve'
            ? guestConfirmedEmail(row.locale, row)
            : guestDeclinedEmail(row.locale, row, { reason: row.decline_reason })
          await resend.emails.send({ from: env.RESEND_FROM_EMAIL, to: row.email, subject: mail.subject, text: mail.text })
          emailed = true
        } catch (err) {
          console.error('decision email failed', err)
        }
      }

      res.status(200).json(emailed
        ? { ok: true, status: row?.status, emailed: true }
        : { ok: true, status: row?.status, emailed: false, emailIssue })
    } catch (err) {
      console.error('reservation-decision failed', err)
      res.status(500).json({ ok: false, error: 'server_error' })
    }
  }
}
