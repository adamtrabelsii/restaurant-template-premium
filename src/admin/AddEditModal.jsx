// src/admin/AddEditModal.jsx
import { useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabaseClient'
import { MANUAL_STATUSES } from './constants'

// Native <select> dropdown popups render with browser/OS colors, not page
// CSS, unless each <option> is styled directly — color-scheme alone isn't
// honoured on every Chrome/Windows theme combination.
const optionStyle = { backgroundColor: 'rgb(21 17 15)', color: 'rgb(244 239 231)' }

export default function AddEditModal({ initial, onClose, onSaved }) {
  const isEdit = Boolean(initial?.id)
  // Pending rows are approved/declined on the Requests page so the guest is emailed.
  const pendingEdit = isEdit && initial.status === 'pending'
  const dialogLabel = isEdit ? 'Edit reservation' : 'Add reservation'
  const dateInputRef = useRef(null)
  const [form, setForm] = useState({
    date: initial?.date || '',
    time: initial?.time || '',
    guests: initial?.guests || 2,
    name: initial?.name || '',
    email: initial?.email || '',
    phone: initial?.phone || '',
    notes: initial?.notes || '',
    // Staff-added bookings default to confirmed because a pending row now lapses after the hold time.
    status: initial?.status || 'confirmed',
  })
  const statusOptions = pendingEdit
    ? ['pending', 'cancelled']
    : MANUAL_STATUSES.includes(form.status) ? MANUAL_STATUSES : [...MANUAL_STATUSES, form.status]
  const [error, setError] = useState(null)
  const [saving, setSaving] = useState(false)

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }))

  // Focus-restoration-to-trigger (like Gallery's lightbox lastTriggerRef) is not
  // implemented here: Dashboard.jsx's "Add reservation"/"Edit" buttons don't pass
  // the triggering element down. If needed later, thread it in as a prop.
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose()
    document.addEventListener('keydown', onKey)
    document.body.style.overflow = 'hidden'
    const focusTimer = setTimeout(() => dateInputRef.current?.focus(), 0)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = ''
      clearTimeout(focusTimer)
    }
  }, [onClose])

  async function handleSubmit(e) {
    e.preventDefault()
    // Intentionally more permissive than the public reservation endpoint (api/reservations.js):
    // no calendar day-of-week/hours allowlisting (timesFor()) and no past-date rejection here.
    // Staff need to be able to enter walk-in/phone/private-event bookings that fall outside the
    // normal public-facing rules, so don't "fix" this by copy-pasting the stricter public checks.
    if (!form.date || !form.time || !form.name || !form.phone) {
      setError('Please fill in date, time, name and phone.')
      return
    }
    if (!Number.isInteger(Number(form.guests)) || Number(form.guests) < 1 || Number(form.guests) > 20) {
      setError('Guests must be a whole number between 1 and 20.')
      return
    }
    setSaving(true)
    setError(null)
    const payload = { ...form, email: form.email || null, guests: Number(form.guests), locale: initial?.locale || 'es' }
    const query = isEdit
      ? supabase.from('reservations').update(payload).eq('id', initial.id)
      : supabase.from('reservations').insert(payload)
    const { error: saveError } = await query
    setSaving(false)
    if (saveError) {
      setError(saveError.message)
      return
    }
    onSaved()
  }

  return (
    <div
      className="fixed inset-0 bg-black/70 flex items-center justify-center p-6 z-50"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={dialogLabel}
    >
      <form
        onSubmit={handleSubmit}
        onClick={e => e.stopPropagation()}
        className="bg-ardor-mid border border-white/10 rounded-sm p-6 w-full max-w-md space-y-4"
      >
        <h2 className="font-cormorant italic text-xl text-white">{dialogLabel}</h2>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-[10px] uppercase tracking-wider text-white/50 mb-1">Date</label>
            <input ref={dateInputRef} type="date" required value={form.date} onChange={e => set('date', e.target.value)}
              className="w-full bg-transparent border border-white/15 text-white text-sm px-2 py-2 rounded-sm [color-scheme:dark]" />
          </div>
          <div>
            <label className="block text-[10px] uppercase tracking-wider text-white/50 mb-1">Time</label>
            <input type="time" required value={form.time} onChange={e => set('time', e.target.value)}
              className="w-full bg-transparent border border-white/15 text-white text-sm px-2 py-2 rounded-sm [color-scheme:dark]" />
          </div>
        </div>

        <div>
          <label className="block text-[10px] uppercase tracking-wider text-white/50 mb-1">Guests</label>
          <input type="number" min={1} max={20} required value={form.guests} onChange={e => set('guests', e.target.value)}
            className="w-full bg-transparent border border-white/15 text-white text-sm px-2 py-2 rounded-sm" />
        </div>

        <div>
          <label className="block text-[10px] uppercase tracking-wider text-white/50 mb-1">Name</label>
          <input type="text" required value={form.name} onChange={e => set('name', e.target.value)}
            className="w-full bg-transparent border border-white/15 text-white text-sm px-2 py-2 rounded-sm" />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-[10px] uppercase tracking-wider text-white/50 mb-1">Email (optional)</label>
            <input type="email" value={form.email} onChange={e => set('email', e.target.value)}
              className="w-full bg-transparent border border-white/15 text-white text-sm px-2 py-2 rounded-sm" />
          </div>
          <div>
            <label className="block text-[10px] uppercase tracking-wider text-white/50 mb-1">Phone</label>
            <input type="tel" required value={form.phone} onChange={e => set('phone', e.target.value)}
              className="w-full bg-transparent border border-white/15 text-white text-sm px-2 py-2 rounded-sm" />
          </div>
        </div>

        <div>
          <label className="block text-[10px] uppercase tracking-wider text-white/50 mb-1">Notes</label>
          <textarea rows={2} value={form.notes} onChange={e => set('notes', e.target.value)}
            className="w-full bg-transparent border border-white/15 text-white text-sm px-2 py-2 rounded-sm resize-none" />
        </div>

        <div>
          <label className="block text-[10px] uppercase tracking-wider text-white/50 mb-1">Status</label>
          <select value={form.status} onChange={e => set('status', e.target.value)}
            className="w-full bg-ardor-darker border border-white/15 text-white text-sm px-2 py-2 rounded-sm [color-scheme:dark]">
            {statusOptions.map(s => <option key={s} value={s} style={optionStyle}>{s}</option>)}
          </select>
          {pendingEdit && (
            <p className="text-xs text-white/50 mt-1">To approve or decline, use the Requests page so the guest is emailed.</p>
          )}
        </div>

        {error && <p role="alert" className="text-xs text-ardor-red">{error}</p>}

        <div className="flex justify-end gap-3 pt-2">
          <button type="button" onClick={onClose} className="text-xs uppercase tracking-wider text-white/50 hover:text-white cursor-pointer">Cancel</button>
          <button type="submit" disabled={saving} className="bg-ardor-gold text-ardor-darker text-xs uppercase tracking-wider font-medium px-4 py-2 rounded-sm disabled:opacity-50 cursor-pointer">
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  )
}
