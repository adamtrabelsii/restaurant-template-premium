// src/admin/DayPanel.jsx
import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabaseClient'
import {
  buildOverride, buildBlock, describeOverride, describeBlock,
  bookingsInWindow, bookingsOutsideWindow, peakWarning,
} from '../lib/adminSchedule'

const KINDS = [
  { value: 'closed', label: 'Close' },
  { value: 'hours', label: 'Change hours / open specially' },
  { value: 'capacity', label: 'Lower capacity' },
  { value: 'stop_sell', label: 'Stop selling times' },
  { value: 'block', label: 'Block seats' },
]
const EMPTY_FORM = {
  kind: 'closed', service: '', first: '', last: '', maxCovers: '', pacing: '',
  start: '', end: '', covers: '', reason: '', publicNote: '', internalNote: '',
}
const hhmm = (t) => String(t).slice(0, 5)
const input = 'w-full bg-transparent border border-white/15 text-sm px-2 py-2 rounded-sm'
const label = 'block text-[10px] uppercase tracking-wider text-white/50 mb-1'

export default function DayPanel({ date, onClose, onChanged }) {
  const [services, setServices] = useState([])
  const [overrides, setOverrides] = useState([])
  const [blocks, setBlocks] = useState([])
  const [bookings, setBookings] = useState([])
  const [ruleNames, setRuleNames] = useState([])
  const [peak, setPeak] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(null)
  const [form, setForm] = useState(EMPTY_FORM)
  const [formError, setFormError] = useState(null)
  const [pending, setPending] = useState(null) // { table, row, affected, warning }
  const [notice, setNotice] = useState(null) // { kind: 'ok'|'error', text }
  const [busy, setBusy] = useState(false)
  const dateRef = useRef(date)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  useEffect(() => { dateRef.current = date }, [date])

  const load = useCallback(async (forDate) => {
    try {
      const [eff, ov, bl, rs, rules, ov2] = await Promise.all([
        supabase.rpc('effective_services', { p_date: forDate }),
        supabase.from('date_overrides').select('*').eq('date', forDate).order('kind'),
        supabase.from('capacity_blocks').select('*').eq('date', forDate).order('start_time'),
        supabase.from('reservations').select('*').eq('date', forDate).in('status', ['pending', 'confirmed', 'seated']).order('time'),
        supabase.from('service_rules').select('service'),
        supabase.rpc('admin_month_overview', { p_from: forDate, p_to: forDate }),
      ])
      if (!mountedRef.current || dateRef.current !== forDate) return
      const failed = [eff, ov, bl, rs, ov2].find(r => r.error)
      if (failed) {
        setLoadError(failed.error.message)
      } else {
        setLoadError(null)
        setServices(eff.data || [])
        setOverrides(ov.data || [])
        setBlocks(bl.data || [])
        setBookings(rs.data || [])
        setRuleNames([...new Set((rules.data || []).map(r => r.service))])
        setPeak(ov2.data?.[0]?.peak_covers || 0)
      }
    } catch {
      if (mountedRef.current && dateRef.current === forDate) setLoadError('Could not load this day. Check your connection and try again.')
    } finally {
      if (mountedRef.current && dateRef.current === forDate) setLoading(false)
    }
  }, [])

  useEffect(() => {
    setLoading(true)
    setNotice(null)
    setPending(null)
    setFormError(null)
    setForm(EMPTY_FORM)
    load(date)
  }, [date, load])

  const set = (k) => (e) => setForm(f => ({ ...f, [k]: e.target.value }))
  const hasClosedOverride = overrides.some(o => o.kind === 'closed')
  const requireCapacity = services.length === 0 && !hasClosedOverride
  const specialOpening = form.kind === 'hours' && requireCapacity
  const serviceNames = [...new Set([...ruleNames, ...services.map(s => s.service)])]

  function windowFor(service) {
    const name = (service || '').trim()
    return name ? services.find(s => s.service === name) || null : null
  }

  // Bookings that would be affected (they are never changed) or a capacity warning.
  function impact(row) {
    if (row.kind === 'closed') {
      if (!row.service) return { affected: bookings }
      const svc = windowFor(row.service)
      return { affected: svc ? bookingsInWindow(bookings, svc.first_seating, svc.last_seating) : bookings }
    }
    if (row.kind === 'hours') {
      const svc = windowFor(row.service)
      const candidates = svc ? bookingsInWindow(bookings, svc.first_seating, svc.last_seating) : bookings
      return { affected: bookingsOutsideWindow(candidates, row.first_seating, row.last_seating) }
    }
    if (row.kind === 'capacity' && row.max_covers !== null) {
      return { warning: peakWarning(peak, row.max_covers) }
    }
    return {}
  }

  async function commit(p) {
    setBusy(true)
    setNotice(null)
    const forDate = date
    try {
      if (p.table === 'date_overrides' && p.row.kind !== 'stop_sell') {
        let q = supabase.from('date_overrides').delete().eq('date', p.row.date).eq('kind', p.row.kind)
        q = p.row.service ? q.eq('service', p.row.service) : q.is('service', null)
        const { error } = await q
        if (error) throw error
      }
      const { error } = await supabase.from(p.table).insert(p.row)
      if (error) throw error
      if (!mountedRef.current || dateRef.current !== forDate) return
      setNotice({ kind: 'ok', text: 'Saved' })
      setPending(null)
      setForm(EMPTY_FORM)
      await load(forDate)
      onChanged?.()
    } catch (err) {
      if (mountedRef.current && dateRef.current === forDate) {
        setNotice({ kind: 'error', text: err?.message || 'Could not save. Try again.' })
      }
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  function submit(e) {
    e.preventDefault()
    setNotice(null)
    setPending(null)
    const built = form.kind === 'block'
      ? buildBlock({ date, start: form.start, end: form.end, covers: form.covers, reason: form.reason })
      : buildOverride({ date, ...form, requireCapacity: form.kind === 'hours' && requireCapacity })
    if (!built.ok) { setFormError(built.error); return }
    setFormError(null)
    const table = form.kind === 'block' ? 'capacity_blocks' : 'date_overrides'
    const { affected = [], warning = null } = table === 'date_overrides' ? impact(built.row) : {}
    const p = { table, row: built.row, affected, warning }
    if (affected.length > 0 || warning) setPending(p)
    else commit(p)
  }

  async function remove(table, id) {
    setBusy(true)
    setNotice(null)
    const forDate = date
    try {
      const { error } = await supabase.from(table).delete().eq('id', id)
      if (error) throw error
      if (!mountedRef.current || dateRef.current !== forDate) return
      setNotice({ kind: 'ok', text: 'Removed' })
      await load(forDate)
      onChanged?.()
    } catch (err) {
      if (mountedRef.current && dateRef.current === forDate) setNotice({ kind: 'error', text: err?.message || 'Could not remove. Try again.' })
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  const removeBtn = 'text-xs uppercase tracking-wider text-white/50 hover:text-ardor-red disabled:opacity-50 cursor-pointer'
  const timeFields = (a, b, la, lb) => (
    <>
      <div><label className={label} htmlFor={`dp-${a}`}>{la}</label><input id={`dp-${a}`} type="time" className={input} value={form[a]} onChange={set(a)} /></div>
      <div><label className={label} htmlFor={`dp-${b}`}>{lb}</label><input id={`dp-${b}`} type="time" className={input} value={form[b]} onChange={set(b)} /></div>
    </>
  )

  return (
    <section aria-label={`Day panel for ${date}`} className="mt-6 border border-white/10 bg-ardor-mid rounded-sm p-4">
      <div className="flex items-center justify-between mb-3">
        <h3 className="font-cormorant italic text-xl">{date}</h3>
        <button type="button" onClick={onClose} className="text-xs uppercase tracking-wider text-white/50 hover:text-white cursor-pointer">Close</button>
      </div>

      <div role="status" aria-live="polite">
        {notice && <p className={`text-sm mb-3 ${notice.kind === 'ok' ? 'text-ardor-gold' : 'text-ardor-red'}`}>{notice.kind === 'error' ? `Not saved: ${notice.text}` : notice.text}</p>}
      </div>
      {loading && <p className="text-white/50 text-sm">Loading…</p>}
      {loadError && <p role="alert" className="text-ardor-red text-sm">{loadError}</p>}

      {!loading && !loadError && (
        <>
          <h4 className="text-[10px] uppercase tracking-wider text-white/50 mb-2">Schedule for this day</h4>
          {services.length === 0 ? <p className="text-sm mb-3">Closed</p> : (
            <ul className="text-sm mb-3 space-y-1">
              {services.map(s => (
                <li key={s.service} className="tabular">
                  {s.service}: {hhmm(s.first_seating)}–{hhmm(s.last_seating)}, {s.max_covers} seats, {s.pacing_max_covers} arrivals per slot, {s.max_large_parties} large parties
                </li>
              ))}
            </ul>
          )}
          {bookings.length === 0 ? <p className="text-sm text-white/50 mb-4">No active bookings.</p> : (
            <table className="w-full text-sm mb-4">
              <thead><tr className="text-left text-[10px] uppercase tracking-wider text-white/50">
                <th className="py-1 pr-3 font-normal">Time</th><th className="pr-3 font-normal">Name</th><th className="pr-3 font-normal">Guests</th><th className="pr-3 font-normal">Phone</th><th className="font-normal">Status</th>
              </tr></thead>
              <tbody>{bookings.map(b => (
                <tr key={b.id} className="border-t border-white/10 tabular">
                  <td className="py-1 pr-3">{hhmm(b.time)}</td><td className="pr-3">{b.name}</td><td className="pr-3">{b.guests}</td><td className="pr-3">{b.phone}</td><td>{b.status}</td>
                </tr>))}</tbody>
            </table>
          )}

          <h4 className="text-[10px] uppercase tracking-wider text-white/50 mb-2">Changes for this date</h4>
          {overrides.length + blocks.length === 0 && <p className="text-sm text-white/50 mb-4">No changes.</p>}
          <ul className="mb-4 space-y-2">
            {overrides.map(o => (
              <li key={o.id} className="flex items-center justify-between gap-3 text-sm">
                <span>{describeOverride(o)}{o.public_note ? ` · shown to guests: ${o.public_note}` : ''}{o.internal_note ? ` · staff: ${o.internal_note}` : ''}</span>
                <button type="button" disabled={busy} className={removeBtn} aria-label={`Remove: ${describeOverride(o)}`} onClick={() => remove('date_overrides', o.id)}>Remove</button>
              </li>
            ))}
            {blocks.map(b => (
              <li key={b.id} className="flex items-center justify-between gap-3 text-sm">
                <span>{describeBlock(b)}</span>
                <button type="button" disabled={busy} className={removeBtn} aria-label={`Remove: ${describeBlock(b)}`} onClick={() => remove('capacity_blocks', b.id)}>Remove</button>
              </li>
            ))}
          </ul>

          <h4 className="text-[10px] uppercase tracking-wider text-white/50 mb-2">Add a change</h4>
          <form onSubmit={submit} className="space-y-3" noValidate>
            <div>
              <label className={label} htmlFor="dp-kind">Type of change</label>
              <select id="dp-kind" className={`${input} bg-ardor-mid`} value={form.kind} onChange={e => { set('kind')(e); setPending(null); setFormError(null) }}>
                {KINDS.map(k => <option key={k.value} value={k.value}>{k.label}</option>)}
              </select>
            </div>
            {specialOpening && (
              <p className="text-sm text-ardor-gold">This day is normally closed. Opening it is a special opening: name the service and give its seats.</p>
            )}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              {form.kind !== 'block' && (
                <div>
                  <label className={label} htmlFor="dp-service">{specialOpening ? 'Service (required)' : 'Service (empty = all)'}</label>
                  <input id="dp-service" list="dp-services" className={input} value={form.service} onChange={set('service')} maxLength={30} />
                  <datalist id="dp-services">{serviceNames.map(n => <option key={n} value={n} />)}</datalist>
                </div>
              )}
              {(form.kind === 'hours' || form.kind === 'stop_sell') && timeFields('first', 'last', 'First time', 'Last time')}
              {(form.kind === 'hours' || form.kind === 'capacity') && (
                <>
                  <div><label className={label} htmlFor="dp-seats">{specialOpening ? 'Seats (required)' : 'Seats'}</label><input id="dp-seats" type="number" min="0" className={input} value={form.maxCovers} onChange={set('maxCovers')} /></div>
                  <div><label className={label} htmlFor="dp-pacing">Arrivals per slot</label><input id="dp-pacing" type="number" min="0" className={input} value={form.pacing} onChange={set('pacing')} /></div>
                </>
              )}
              {form.kind === 'block' && (
                <>
                  {timeFields('start', 'end', 'Block from', 'Block until')}
                  <div><label className={label} htmlFor="dp-covers">Seats to block</label><input id="dp-covers" type="number" min="1" className={input} value={form.covers} onChange={set('covers')} /></div>
                  <div><label className={label} htmlFor="dp-reason">Reason</label><input id="dp-reason" className={input} value={form.reason} onChange={set('reason')} maxLength={200} /></div>
                </>
              )}
            </div>
            {form.kind !== 'block' && (
              <div className="grid md:grid-cols-2 gap-3">
                <div><label className={label} htmlFor="dp-public">Note shown to guests</label><input id="dp-public" className={input} value={form.publicNote} onChange={set('publicNote')} maxLength={200} /></div>
                <div><label className={label} htmlFor="dp-internal">Note for staff only</label><input id="dp-internal" className={input} value={form.internalNote} onChange={set('internalNote')} maxLength={500} /></div>
              </div>
            )}
            {formError && <p role="alert" className="text-ardor-red text-sm">{formError}</p>}

            {pending ? (
              <div role="alertdialog" aria-label="Confirm change" className="border border-amber-400/60 rounded-sm p-3 text-sm">
                {pending.affected.length > 0 && (
                  <>
                    <p className="mb-2">These {pending.affected.length} {pending.affected.length === 1 ? 'booking stays' : 'bookings stay'} booked. Contact these guests.</p>
                    <ul className="mb-2 space-y-1 tabular">
                      {pending.affected.map(b => <li key={b.id}>{hhmm(b.time)} · {b.name} · {b.guests} {b.guests === 1 ? 'guest' : 'guests'} · {b.phone}</li>)}
                    </ul>
                  </>
                )}
                {pending.warning && <p className="mb-2">{pending.warning}</p>}
                <div className="flex gap-3">
                  <button type="button" autoFocus disabled={busy} onClick={() => commit(pending)} className="bg-ardor-gold text-ardor-darker text-xs uppercase tracking-wider font-medium px-4 py-2 rounded-sm disabled:opacity-50 cursor-pointer">Save anyway</button>
                  <button type="button" onClick={() => setPending(null)} className="text-xs uppercase tracking-wider text-white/50 hover:text-white cursor-pointer">Cancel</button>
                </div>
              </div>
            ) : (
              <button type="submit" disabled={busy} className="bg-ardor-gold text-ardor-darker text-xs uppercase tracking-wider font-medium px-4 py-2 rounded-sm disabled:opacity-50 cursor-pointer">
                {busy ? 'Saving…' : 'Save change'}
              </button>
            )}
          </form>
        </>
      )}
    </section>
  )
}
