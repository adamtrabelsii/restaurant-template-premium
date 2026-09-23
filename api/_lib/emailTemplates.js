// api/_lib/emailTemplates.js
//
// Pure email text builders (no network). Guests are never told "confirmed"
// before the manager approves (design doc §5). Unknown locales fall back to
// Spanish, matching the restaurant's default.

const oneLine = (s) => String(s ?? '').replace(/[\r\n]+/g, ' ').trim()

export function ownerNotificationEmail({ name, date, time, guests, phone, email, notes }, { siteUrl } = {}) {
  const where = siteUrl ? `${String(siteUrl).replace(/\/+$/, '')}/admin` : null
  return {
    subject: `New reservation request — ${oneLine(name)}, ${date} ${time}`,
    text: [
      'New reservation request received. It holds the seats until you approve or decline it.',
      '',
      `Name: ${name}`,
      `Date: ${date}`,
      `Time: ${time}`,
      `Guests: ${guests}`,
      `Phone: ${phone}`,
      `Email: ${email || '—'}`,
      `Notes: ${notes || '—'}`,
      '',
      where
        ? `Approve or decline it here: ${where}`
        : 'Approve or decline it in the admin panel.',
    ].join('\n'),
  }
}

const REQUEST_RECEIVED = {
  en: ({ name, date, time, guests }, { hours }) => ({
    subject: 'We received your reservation request at ARDOR',
    text: [
      `Hi ${name},`,
      '',
      `Thank you! We received your request and are holding the table while we review it:`,
      '',
      `Date: ${date}`,
      `Time: ${time}`,
      `Guests: ${guests}`,
      '',
      `Your reservation is not confirmed yet. We will reply within ${hours} hours. If you need to change or cancel the request, just reply to this email.`,
      '',
      '— ARDOR',
    ].join('\n'),
  }),
  es: ({ name, date, time, guests }, { hours }) => ({
    subject: 'Hemos recibido tu solicitud de reserva en ARDOR',
    text: [
      `Hola ${name},`,
      '',
      '¡Gracias! Hemos recibido tu solicitud y te guardamos la mesa mientras la revisamos:',
      '',
      `Fecha: ${date}`,
      `Hora: ${time}`,
      `Comensales: ${guests}`,
      '',
      `Tu reserva todavía no está confirmada. Te responderemos en un máximo de ${hours} horas. Si necesitas cambiar o cancelar la solicitud, responde a este correo.`,
      '',
      '— ARDOR',
    ].join('\n'),
  }),
}

const CONFIRMED = {
  en: ({ name, date, time, guests }) => ({
    subject: 'Your reservation at ARDOR is confirmed',
    text: [
      `Hi ${name},`,
      '',
      'Good news, your reservation at ARDOR is confirmed:',
      '',
      `Date: ${date}`,
      `Time: ${time}`,
      `Guests: ${guests}`,
      '',
      'We look forward to welcoming you. If you need to change or cancel your booking, just reply to this email.',
      '',
      '— ARDOR',
    ].join('\n'),
  }),
  es: ({ name, date, time, guests }) => ({
    subject: 'Tu reserva en ARDOR está confirmada',
    text: [
      `Hola ${name},`,
      '',
      'Buenas noticias, tu reserva en ARDOR está confirmada:',
      '',
      `Fecha: ${date}`,
      `Hora: ${time}`,
      `Comensales: ${guests}`,
      '',
      'Te esperamos con ilusión. Si necesitas cambiar o cancelar tu reserva, responde a este correo.',
      '',
      '— ARDOR',
    ].join('\n'),
  }),
}

const DECLINED = {
  en: ({ name, date, time }, { reason }) => ({
    subject: 'We are unable to confirm your reservation at ARDOR',
    text: [
      `Hi ${name},`,
      '',
      `We are sorry, but we are unable to confirm your request for ${date} at ${time}.`,
      ...(reason ? ['', String(reason)] : []),
      '',
      'You are welcome to try another date or time, or reply to this email and we will help you find a table.',
      '',
      '— ARDOR',
    ].join('\n'),
  }),
  es: ({ name, date, time }, { reason }) => ({
    subject: 'No podemos confirmar tu reserva en ARDOR',
    text: [
      `Hola ${name},`,
      '',
      `Lo sentimos, no podemos confirmar tu solicitud para el ${date} a las ${time}.`,
      ...(reason ? ['', String(reason)] : []),
      '',
      'Puedes probar con otra fecha u hora, o responder a este correo y te ayudaremos a encontrar mesa.',
      '',
      '— ARDOR',
    ].join('\n'),
  }),
}

const EXPIRED = {
  en: ({ name, date, time }) => ({
    subject: 'We could not confirm your ARDOR reservation in time',
    text: [
      `Hi ${name},`,
      '',
      `We were not able to confirm your request for ${date} at ${time} in time, so the table has been released.`,
      '',
      'Please try again on our website or reply to this email, and we will be glad to help.',
      '',
      '— ARDOR',
    ].join('\n'),
  }),
  es: ({ name, date, time }) => ({
    subject: 'No pudimos confirmar tu reserva en ARDOR a tiempo',
    text: [
      `Hola ${name},`,
      '',
      `No pudimos confirmar a tiempo tu solicitud para el ${date} a las ${time}, así que hemos liberado la mesa.`,
      '',
      'Vuelve a intentarlo en nuestra web o responde a este correo y con gusto te ayudaremos.',
      '',
      '— ARDOR',
    ].join('\n'),
  }),
}

const pick = (table, locale) => table[locale] || table.es

export const guestRequestReceivedEmail = (locale, row, { hours = 24 } = {}) => pick(REQUEST_RECEIVED, locale)(row, { hours })
export const guestConfirmedEmail = (locale, row) => pick(CONFIRMED, locale)(row)
export const guestDeclinedEmail = (locale, row, { reason } = {}) => pick(DECLINED, locale)(row, { reason })
export const guestExpiredEmail = (locale, row) => pick(EXPIRED, locale)(row)

// TEMPORARY bridge: api/reservations.js still imports this old name, and
// vite.config.js bundles api/ files, so a missing export would break every
// test run. Task 4 switches the import to guestRequestReceivedEmail and MUST
// delete this line (it would send the "confirmed" wording for a mere request).
export const guestConfirmationEmail = guestConfirmedEmail
