import { describe, it, expect } from 'vitest'
import {
  ownerNotificationEmail,
  guestRequestReceivedEmail,
  guestConfirmedEmail,
  guestDeclinedEmail,
  guestExpiredEmail,
} from './emailTemplates.js'

const row = { name: 'Ana', date: '2026-10-07', time: '20:00', guests: 4, phone: '+34600000001', email: 'ana@example.com', notes: 'Gluten free', locale: 'en' }

describe('ownerNotificationEmail', () => {
  it('describes the request and links to the admin panel when SITE_URL is known', () => {
    const m = ownerNotificationEmail(row, { siteUrl: 'https://example.com' })
    expect(m.subject).toContain('Ana')
    expect(m.subject).toContain('2026-10-07')
    expect(m.text).toContain('Gluten free')
    expect(m.text).toContain('https://example.com/admin')
  })
  it('falls back to a generic hint without a site URL and tolerates missing email/notes', () => {
    const m = ownerNotificationEmail({ ...row, email: null, notes: null })
    expect(m.text).toContain('admin panel')
    expect(m.text).toContain('Email: —')
    expect(m.text).not.toContain('undefined')
  })
  it('strips line breaks from the subject', () => {
    const m = ownerNotificationEmail({ ...row, name: 'A\r\nBcc: x@y.z' })
    expect(m.subject).not.toMatch(/[\r\n]/)
  })
})

describe('guestRequestReceivedEmail', () => {
  it('says the request was received, states the response time, and never says confirmed', () => {
    const en = guestRequestReceivedEmail('en', row, { hours: 24 })
    expect(en.subject.toLowerCase()).toContain('request')
    expect(en.text).toContain('24')
    expect(en.subject.toLowerCase()).not.toContain('confirmed')
    expect(en.text.toLowerCase()).not.toContain('is confirmed')
    const es = guestRequestReceivedEmail('es', { ...row, locale: 'es' }, { hours: 24 })
    expect(es.subject.toLowerCase()).toContain('solicitud')
    expect(es.subject.toLowerCase()).not.toContain('confirmada')
  })
  it('falls back to Spanish for an unknown locale', () => {
    expect(guestRequestReceivedEmail('fr', row, { hours: 24 }).subject.toLowerCase()).toContain('solicitud')
  })
})

describe('guestConfirmedEmail', () => {
  it('confirms in both languages with the booking details', () => {
    const en = guestConfirmedEmail('en', row)
    expect(en.subject.toLowerCase()).toContain('confirmed')
    expect(en.text).toContain('2026-10-07')
    expect(en.text).toContain('20:00')
    const es = guestConfirmedEmail('es', row)
    expect(es.subject.toLowerCase()).toContain('confirmada')
    expect(es.text).toContain('Comensales: 4')
  })
})

describe('guestDeclinedEmail', () => {
  it('apologises and includes the manager reason when given', () => {
    const m = guestDeclinedEmail('en', row, { reason: 'We are fully booked that night.' })
    expect(m.subject.toLowerCase()).toContain('unable')
    expect(m.text).toContain('We are fully booked that night.')
  })
  it('works without a reason', () => {
    const m = guestDeclinedEmail('es', row, {})
    expect(m.text).not.toContain('undefined')
    expect(m.text).not.toContain('null')
  })
})

describe('guestExpiredEmail', () => {
  it('explains we could not confirm in time and invites them to try again or call', () => {
    const en = guestExpiredEmail('en', row)
    expect(en.text.toLowerCase()).toContain('try again')
    const es = guestExpiredEmail('es', row)
    expect(es.text.toLowerCase()).toContain('intent')
  })
})
