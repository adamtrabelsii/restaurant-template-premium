// api/_lib/emailTemplates.js
export function ownerNotificationEmail({ name, date, time, guests, phone, email, notes }) {
  return {
    subject: `New reservation — ${name}, ${date} ${time}`,
    text: [
      'New reservation request received.',
      '',
      `Name: ${name}`,
      `Date: ${date}`,
      `Time: ${time}`,
      `Guests: ${guests}`,
      `Phone: ${phone}`,
      `Email: ${email || '—'}`,
      `Notes: ${notes || '—'}`,
      '',
      'Confirm, cancel, or update this booking in the admin panel.',
    ].join('\n'),
  }
}

const GUEST_TEMPLATES = {
  en: ({ name, date, time, guests }) => ({
    subject: 'Your reservation at ARDOR is confirmed',
    text: [
      `Hi ${name},`,
      '',
      'Thank you for your reservation at ARDOR:',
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
      'Gracias por tu reserva en ARDOR:',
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

export function guestConfirmationEmail(locale, data) {
  const build = GUEST_TEMPLATES[locale] || GUEST_TEMPLATES.es
  return build(data)
}
