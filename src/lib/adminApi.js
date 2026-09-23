// src/lib/adminApi.js
//
// Browser-side helpers for the admin panel's approve/decline flow. The status
// change and the guest email run on the server (api/reservation-decision);
// this file only calls it and words the result for the manager.

export async function decideReservation(supabaseClient, id, action, reason, fetchImpl = fetch) {
  const { data } = await supabaseClient.auth.getSession()
  const token = data?.session?.access_token
  if (!token) return { ok: false, error: 'unauthorized' }
  try {
    const res = await fetchImpl('/api/reservation-decision', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ id, action, reason }),
    })
    const body = await res.json().catch(() => null)
    if (body && typeof body === 'object' && 'ok' in body) return body
    return { ok: false, error: 'server_error' }
  } catch {
    return { ok: false, error: 'network' }
  }
}

export function describeDecision(action, result, row) {
  if (result.ok) {
    const verb = action === 'approve' ? 'Approved' : 'Declined'
    if (result.emailed) return `${verb}. ${row.name} was emailed.`
    if (result.emailIssue === 'no_email') return `${verb}. No email on file: call ${row.name} at ${row.phone}.`
    if (result.emailIssue === 'send_failed') return `${verb}. The email could not be sent: call ${row.name} at ${row.phone}.`
    return `${verb}. No email was sent (none on file or sending failed): call ${row.name} at ${row.phone}.`
  }
  switch (result.error) {
    case 'not_pending': return 'This request was already handled. The list has been refreshed.'
    case 'lapsed': return 'This request expired before it was answered, so its seats were released. Add the booking manually if you still want it.'
    case 'past_slot': return 'This booking time has already passed, so it cannot be approved. Decline it, or add the booking manually if the guest is still coming.'
    case 'not_found': return 'This request no longer exists.'
    case 'unauthorized': return 'Your session ended. Please log in again.'
    case 'network': return 'Could not reach the server. Check your connection and try again.'
    default: return 'Something went wrong. Please try again.'
  }
}

export function waitingLabel(createdAt, now = Date.now()) {
  const minutes = Math.floor((now - new Date(createdAt).getTime()) / 60000)
  if (minutes < 1) return 'waiting <1 min'
  if (minutes < 60) return `waiting ${minutes} min`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `waiting ${hours} h`
  return `waiting ${Math.floor(hours / 24)} d`
}

// 'ok' < 50% of the hold time, 'warn' from 50%, 'urgent' from 80%.
export function ageLevel(createdAt, holdHours, now = Date.now()) {
  const ratio = (now - new Date(createdAt).getTime()) / (holdHours * 3600 * 1000)
  if (ratio >= 0.8) return 'urgent'
  if (ratio >= 0.5) return 'warn'
  return 'ok'
}

export const REQUESTS_CHANGED_EVENT = 'ardor:requests-changed'

// Pending requests still inside the hold window: the same set the Requests page shows.
// The header badge is decorative, so this never throws.
export async function countOpenRequests(supabaseClient, now = Date.now()) {
  try {
    const { data: settings } = await supabaseClient.from('settings').select('pending_hold_hours').maybeSingle()
    const hours = settings?.pending_hold_hours || 24
    const cutoff = new Date(now - hours * 3600 * 1000).toISOString()
    const { count, error } = await supabaseClient
      .from('reservations')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'pending')
      .gt('created_at', cutoff)
    if (error) return 0
    return count || 0
  } catch {
    return 0
  }
}

// Tells the admin header to re-count after anything that can change the pending set.
export function notifyRequestsChanged() {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new Event(REQUESTS_CHANGED_EVENT))
}
