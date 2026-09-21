// api/reservations.js
import { createClient } from '@supabase/supabase-js'
import { Resend } from 'resend'
import { slotsForDate } from '../src/lib/schedule.js'
import { fetchScheduleRules } from '../src/lib/scheduleData.js'
import { ownerNotificationEmail, guestConfirmationEmail } from './_lib/emailTemplates.js'

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)
const resend = new Resend(process.env.RESEND_API_KEY)

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// Generous 2-day grace window because "today" is computed from the guest's
// browser-local date, not a fixed restaurant timezone. Depending on how far
// behind UTC the guest's timezone is (up to UTC-12) and how late in their
// own day they're booking, their local "today" can map to a UTC-midnight
// instant that's more than 24 hours behind the server's UTC clock. Widening
// the window comfortably covers every real-world UTC offset (UTC-12 to
// UTC+14) plus a full day of "how late in their day" the guest might be,
// without needing per-request timezone math.
function isPastDate(dateStr) {
  const requested = new Date(`${dateStr}T00:00:00Z`)
  const graceFloor = new Date(Date.now() - 48 * 60 * 60 * 1000)
  return requested < graceFloor
}

// Strips CR/LF from free-text fields before they're stored or interpolated
// into email subject/body text. Belt-and-suspenders hygiene: most email
// providers' JSON APIs treat subject as an opaque string (not raw SMTP
// text), but stripping control chars costs nothing and closes the door on
// any downstream provider that behaves unexpectedly.
const stripControlChars = (s) => String(s).replace(/[\r\n]+/g, ' ').trim()

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, error: 'method_not_allowed' })
    return
  }

  try {
    const body = req.body || {}
    const { website, date, time, guests, name, email, phone, notes, locale } = body

    // Honeypot: bots fill every field, including this hidden one. Real users
    // never see it. Respond exactly like a success so we don't tip them off.
    if (website) {
      res.status(200).json({ ok: true })
      return
    }

    if (!date || !time || !guests || !name || !phone) {
      res.status(400).json({ ok: false, error: 'invalid' })
      return
    }
    const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
    const dateMatch = DATE_RE.exec(date)
    const parsedDate = dateMatch ? new Date(`${date}T00:00:00Z`) : null
    const isValidCalendarDate =
      dateMatch &&
      !Number.isNaN(parsedDate.getTime()) &&
      parsedDate.getUTCFullYear() === Number(dateMatch[1]) &&
      parsedDate.getUTCMonth() + 1 === Number(dateMatch[2]) &&
      parsedDate.getUTCDate() === Number(dateMatch[3])
    if (!isValidCalendarDate) {
      res.status(400).json({ ok: false, error: 'invalid' })
      return
    }
    if (!Number.isInteger(guests) || guests < 1 || guests > 20) {
      res.status(400).json({ ok: false, error: 'invalid' })
      return
    }
    if (email && !EMAIL_RE.test(email)) {
      res.status(400).json({ ok: false, error: 'invalid' })
      return
    }
    if (isPastDate(date)) {
      res.status(400).json({ ok: false, error: 'invalid' })
      return
    }

    const { rules, overrides } = await fetchScheduleRules(supabase, date)
    const allowed = slotsForDate(date, rules, overrides)
    if (!allowed || !allowed.includes(time)) {
      res.status(400).json({ ok: false, error: 'closed' })
      return
    }

    const safeLocale = locale === 'en' ? 'en' : 'es'
    const row = {
      date,
      time,
      guests: Number(guests),
      name: stripControlChars(name).slice(0, 200),
      email: email ? String(email).slice(0, 200) : null,
      phone: stripControlChars(phone).slice(0, 50),
      notes: notes ? stripControlChars(notes).slice(0, 1000) : null,
      locale: safeLocale,
    }

    const { error: insertError } = await supabase.from('reservations').insert(row)
    if (insertError) {
      console.error('reservations insert failed', insertError)
      res.status(500).json({ ok: false, error: 'server_error' })
      return
    }

    // The booking is saved — from here on, email failures are logged only,
    // never surfaced as a failure to the guest.
    try {
      const owner = ownerNotificationEmail(row)
      await resend.emails.send({
        from: process.env.RESEND_FROM_EMAIL,
        to: process.env.RESTAURANT_NOTIFICATION_EMAIL,
        subject: owner.subject,
        text: owner.text,
      })
    } catch (err) {
      console.error('owner notification email failed', err)
    }

    if (row.email) {
      try {
        const guest = guestConfirmationEmail(safeLocale, row)
        await resend.emails.send({
          from: process.env.RESEND_FROM_EMAIL,
          to: row.email,
          subject: guest.subject,
          text: guest.text,
        })
      } catch (err) {
        console.error('guest confirmation email failed', err)
      }
    }

    res.status(200).json({ ok: true })
  } catch (err) {
    console.error('reservations handler failed', err)
    res.status(500).json({ ok: false, error: 'server_error' })
  }
}
