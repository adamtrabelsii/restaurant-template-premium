// src/lib/reservationHours.js
// Shared between the client wizard and the serverless function so the
// allowed time slots can never drift between what the UI offers and what
// the server accepts.
export const DINNER_TIMES = ['19:00', '19:30', '20:00', '20:30', '21:00', '21:30', '22:00']
export const SUNDAY_TIMES = ['13:00', '13:30', '14:00', '14:30', '15:00', '15:30']

// Matches the opening hours in the footer + JSON-LD:
// closed Mondays, lunch-only Sundays, dinner Tue–Sat.
export function timesFor(dateStr) {
  if (!dateStr) return DINNER_TIMES
  const day = new Date(`${dateStr}T12:00:00`).getDay()
  if (day === 1) return null // Monday — closed
  if (day === 0) return SUNDAY_TIMES
  return DINNER_TIMES
}
