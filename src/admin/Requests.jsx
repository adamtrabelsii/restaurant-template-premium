// src/admin/Requests.jsx
import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabaseClient'
import AdminLayout from './AdminLayout'
import { decideReservation, describeDecision, waitingLabel, ageLevel, notifyRequestsChanged } from '../lib/adminApi'

const LEVEL_CLASS = { ok: 'text-white/50', warn: 'text-amber-400', urgent: 'text-ardor-red' }

export default function Requests() {
  const [rows, setRows] = useState([])
  const [holdHours, setHoldHours] = useState(24)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [notice, setNotice] = useState(null) // { kind: 'ok'|'error', text }
  const [busyId, setBusyId] = useState(null)
  const [decliningId, setDecliningId] = useState(null)
  const [reason, setReason] = useState('')
  const [, setTick] = useState(0) // re-render so "waiting 3 h" stays fresh

  const load = useCallback(async () => {
    try {
      const [{ data: settings }, { data, error: fetchError }] = await Promise.all([
        supabase.from('settings').select('pending_hold_hours').maybeSingle(),
        supabase.from('reservations').select('*').eq('status', 'pending').order('created_at', { ascending: true }),
      ])
      const hours = settings?.pending_hold_hours || 24
      setHoldHours(hours)
      if (fetchError) {
        setError(fetchError.message)
      } else {
        setError(null)
        // Requests past the hold time no longer hold seats and cannot be approved.
        const cutoff = Date.now() - hours * 3600 * 1000
        setRows((data || []).filter(r => new Date(r.created_at).getTime() > cutoff))
      }
    } catch {
      setError('Could not load requests. Check your connection and try again.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
    const refresh = setInterval(() => { load(); setTick(t => t + 1) }, 60000)
    const onFocus = () => load()
    window.addEventListener('focus', onFocus)
    return () => { clearInterval(refresh); window.removeEventListener('focus', onFocus) }
  }, [load])

  async function decide(row, action) {
    setBusyId(row.id)
    setNotice(null)
    let result
    try {
      result = await decideReservation(supabase, row.id, action, action === 'decline' ? reason : undefined)
    } catch {
      result = { ok: false, error: 'network' }
    } finally {
      setBusyId(null)
    }
    setNotice({ kind: result.ok ? 'ok' : 'error', text: describeDecision(action, result, row) })
    if (result.ok || result.error === 'not_pending' || result.error === 'lapsed') {
      setDecliningId(null)
      setReason('')
      load()
      notifyRequestsChanged()
    }
  }

  return (
    <AdminLayout>
      <h2 className="font-cormorant italic text-2xl mb-1">Requests</h2>
      <p className="text-white/50 text-sm mb-6">
        Each request holds its seats until you answer, or for {holdHours} hours. Oldest first.
      </p>

      <div role="status" aria-live="polite">
        {notice && (
          <p className={`text-sm mb-4 ${notice.kind === 'ok' ? 'text-ardor-gold' : 'text-ardor-red'}`}>{notice.text}</p>
        )}
      </div>
      {loading && <p className="text-white/50 text-sm">Loading…</p>}
      {error && <p role="alert" className="text-ardor-red text-sm">{error}</p>}
      {!loading && !error && rows.length === 0 && <p className="text-white/50 text-sm">No pending requests.</p>}

      <ul className="space-y-3">
        {rows.map(r => {
          const level = ageLevel(r.created_at, holdHours)
          const declining = decliningId === r.id
          return (
            <li key={r.id} className="border border-white/10 bg-ardor-mid rounded-sm p-3 sm:p-4">
              <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
                <span className="font-medium">{r.name}</span>
                <span className="tabular">{r.date} · {r.time}</span>
                <span className="tabular">{r.guests} {r.guests === 1 ? 'guest' : 'guests'}</span>
                <span className={`text-xs ${LEVEL_CLASS[level]}`}>{waitingLabel(r.created_at)}</span>
              </div>
              <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-white/70 mt-2">
                <a href={`tel:${r.phone}`} className="tabular hover:text-ardor-gold">{r.phone}</a>
                <span className="break-all">{r.email || 'no email on file'}</span>
              </div>
              {r.notes && <p className="text-sm text-white/60 mt-2">“{r.notes}”</p>}

              {declining ? (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <input
                    type="text" autoFocus value={reason} onChange={e => setReason(e.target.value)} maxLength={500}
                    placeholder="Reason for the guest (optional)"
                    aria-label={`Reason for declining ${r.name}`}
                    className="flex-1 min-w-[220px] bg-transparent border border-white/15 text-sm px-2 py-2 rounded-sm"
                  />
                  <button onClick={() => decide(r, 'decline')} aria-label={`Confirm decline of ${r.name}`} disabled={busyId === r.id}
                    className="text-xs uppercase tracking-wider px-3 py-2 rounded-sm border border-ardor-red text-ardor-red disabled:opacity-50 cursor-pointer">
                    {busyId === r.id ? 'Declining…' : 'Confirm decline'}
                  </button>
                  <button onClick={() => { setDecliningId(null); setReason('') }} className="text-xs uppercase tracking-wider text-white/50 hover:text-white cursor-pointer">Cancel</button>
                </div>
              ) : (
                <div className="mt-3 flex flex-wrap gap-3">
                  <button onClick={() => decide(r, 'approve')} aria-label={`Approve ${r.name}`} disabled={busyId === r.id}
                    className="bg-ardor-gold text-ardor-darker text-xs uppercase tracking-wider font-medium px-4 py-2 rounded-sm disabled:opacity-50 cursor-pointer">
                    {busyId === r.id ? 'Approving…' : 'Approve'}
                  </button>
                  <button onClick={() => { setDecliningId(r.id); setReason(''); setNotice(null) }} aria-label={`Decline ${r.name}`} disabled={busyId === r.id}
                    className="text-xs uppercase tracking-wider px-4 py-2 rounded-sm border border-white/20 text-white/70 hover:text-white disabled:opacity-50 cursor-pointer">
                    Decline
                  </button>
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </AdminLayout>
  )
}
