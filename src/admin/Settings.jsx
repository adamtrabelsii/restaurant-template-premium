// src/admin/Settings.jsx
// Weekly schedule, table times and booking rules. Three independent sections,
// each loads and saves on its own.
import { useEffect, useRef, useState } from 'react'
import AdminLayout from './AdminLayout'
import { supabase } from '../lib/supabaseClient'
import { validateRule, validateTurnBands, validateSettings, pacingWarning, rulesOverlap } from '../lib/adminSchedule'

const input = 'w-full bg-transparent border border-white/15 text-sm px-2 py-2 rounded-sm'
const label = 'block text-[10px] uppercase tracking-wider text-white/50 mb-1'
const btn = 'min-h-[36px] text-xs uppercase tracking-wider border border-white/25 px-3 py-2 rounded-sm hover:bg-white/10 disabled:opacity-50 disabled:cursor-not-allowed'
const hhmm = (t) => String(t || '').slice(0, 5)

// Monday first; values are JS getDay() numbers.
const DAYS = [
  [1, 'Monday'], [2, 'Tuesday'], [3, 'Wednesday'], [4, 'Thursday'],
  [5, 'Friday'], [6, 'Saturday'], [0, 'Sunday'],
]

function useMounted() {
  const ref = useRef(true)
  useEffect(() => {
    ref.current = true
    return () => { ref.current = false }
  }, [])
  return ref
}

function Section({ id, title, hint, children }) {
  return (
    <section id={id} className="border border-white/10 rounded-sm p-3 sm:p-4 mb-8 min-w-0 scroll-mt-4">
      <h3 className="font-cormorant italic text-xl mb-1">{title}</h3>
      {hint && <p className="text-white/50 text-xs mb-4">{hint}</p>}
      {children}
    </section>
  )
}

// A labelled sub-block within a Section, so a long field grid reads as
// grouped questions ("when can guests book?") instead of one flat list.
function Group({ title, hint, children }) {
  return (
    <div className="mb-5 last:mb-0">
      <h4 className="text-xs uppercase tracking-wider text-ardor-gold/80 mb-0.5">{title}</h4>
      {hint && <p className="text-white/40 text-xs mb-2">{hint}</p>}
      <div className="grid grid-cols-2 md:grid-cols-3 gap-3">{children}</div>
    </div>
  )
}

function Msg({ loading, loadError, notice }) {
  return (
    <>
      {loading && <p className="text-white/50 text-sm" role="status">Loading…</p>}
      {loadError && <p className="text-red-400 text-sm" role="alert">{loadError}</p>}
      {notice && (
        <p
          className={`text-sm my-2 ${notice.kind === 'error' ? 'text-red-400' : 'text-green-400'}`}
          role={notice.kind === 'error' ? 'alert' : 'status'}
        >
          {notice.text}
        </p>
      )}
    </>
  )
}

/* ---------------- Weekly schedule ---------------- */

const toRow = (r) => ({
  key: r.id, id: r.id, weekday: r.weekday, service: r.service,
  first_seating: hhmm(r.first_seating), last_seating: hhmm(r.last_seating),
  slot_minutes: String(r.slot_minutes), max_covers: String(r.max_covers),
  pacing_max_covers: String(r.pacing_max_covers), max_large_parties: String(r.max_large_parties),
  active: !!r.active, isNew: false,
})

let tempCounter = 0
const newRow = (weekday) => ({
  key: `new-${++tempCounter}`, id: null, weekday, service: 'dinner',
  first_seating: '19:00', last_seating: '22:00', slot_minutes: '30',
  max_covers: '40', pacing_max_covers: '12', max_large_parties: '2', active: true, isNew: true,
})

// Empty string is invalid, never 0.
const num = (v) => (String(v).trim() === '' ? NaN : Number(v))

function RuleRow({ row, busy, error, confirming, onChange, onSave, onDelete, onAskDelete, onCancelDelete }) {
  const id = `rule-${row.key}`
  const field = (k, text, props = {}) => (
    <div>
      <label className={label} htmlFor={`${id}-${k}`}>{text}</label>
      <input
        id={`${id}-${k}`} className={input} value={row[k]} disabled={busy}
        onChange={(e) => onChange(row.key, { [k]: e.target.value })} {...props}
      />
    </div>
  )
  return (
    <div className="border border-white/10 rounded-sm p-3 mt-2">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {field('service', 'Service', { maxLength: 30 })}
        {field('first_seating', 'First seating', { type: 'time' })}
        {field('last_seating', 'Last seating', { type: 'time' })}
        {field('slot_minutes', 'Slot (min)', { type: 'number', min: 5, max: 240 })}
        {field('max_covers', 'Seats', { type: 'number', min: 0 })}
        {field('pacing_max_covers', 'Arrivals per slot', { type: 'number', min: 0 })}
        {field('max_large_parties', 'Large parties', { type: 'number', min: 0 })}
        <div className="flex items-end">
          <label className="flex items-center gap-2 text-sm pb-2">
            <input
              type="checkbox" checked={row.active} disabled={busy}
              onChange={(e) => onChange(row.key, { active: e.target.checked })}
            />
            Active
          </label>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" className={btn} disabled={busy} onClick={() => onSave(row.key)}>
          {row.isNew ? 'Add' : 'Save'}
        </button>
        {confirming ? (
          <span className="flex items-center gap-2 text-sm">
            Delete this service?
            <button type="button" className={btn} disabled={busy} onClick={() => onDelete(row.key)}>Yes</button>
            <button type="button" className={btn} disabled={busy} onClick={onCancelDelete}>No</button>
          </span>
        ) : (
          <button type="button" className={btn} disabled={busy} onClick={() => onAskDelete(row.key)}>
            {row.isNew ? 'Discard' : 'Delete'}
          </button>
        )}
      </div>
      {error && <p className="text-red-400 text-sm mt-2" role="alert">{error}</p>}
    </div>
  )
}

function WeeklySchedule() {
  const mounted = useMounted()
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(null)
  const [notice, setNotice] = useState(null)
  const [rowErrors, setRowErrors] = useState({})
  const [busyKey, setBusyKey] = useState(null)
  const [confirmKey, setConfirmKey] = useState(null)
  const [warning, setWarning] = useState(null)
  const maxPartyRef = useRef(null)
  const busyRef = useRef(false)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        supabase.from('settings').select('max_party_size_online').eq('id', true).single()
          .then(({ data }) => { if (data) maxPartyRef.current = data.max_party_size_online }, () => {})
        const { data, error } = await supabase.from('service_rules').select('*').order('weekday').order('first_seating')
        if (cancelled) return
        if (error) setLoadError(error.message)
        else setRows((data || []).map(toRow))
      } catch {
        if (!cancelled) setLoadError('Could not load the weekly schedule. Check your connection and try again.')
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [])

  const change = (key, patch) => setRows(rs => rs.map(r => (r.key === key ? { ...r, ...patch } : r)))
  const setErr = (key, text) => setRowErrors(e => ({ ...e, [key]: text }))

  const save = async (key) => {
    if (busyRef.current) return
    const row = rows.find(r => r.key === key)
    if (!row) return
    setNotice(null)
    setWarning(null)
    const payload = {
      weekday: row.weekday,
      service: row.service.trim(),
      first_seating: row.first_seating,
      last_seating: row.last_seating,
      slot_minutes: num(row.slot_minutes),
      max_covers: num(row.max_covers),
      pacing_max_covers: num(row.pacing_max_covers),
      max_large_parties: num(row.max_large_parties),
      active: row.active,
    }
    const problem = validateRule(payload)
    if (problem) { setErr(key, problem); return }
    const sameName = rows.some(r => r.key !== key && r.weekday === payload.weekday && r.service.trim().toLowerCase() === payload.service.toLowerCase())
    if (sameName) { setErr(key, 'That weekday already has a service with this name.'); return }
    const clash = rulesOverlap(rows, { ...payload, id: row.id })
    if (clash) {
      const o = clash.other
      setErr(key, `This overlaps another service on the same day (${o.service} ${hhmm(o.first_seating)}–${hhmm(o.last_seating)}). Overlapping services can make times unbookable.`)
      return
    }
    setErr(key, null)
    busyRef.current = true
    setBusyKey(key)
    try {
      const q = row.isNew
        ? supabase.from('service_rules').insert(payload).select().single()
        : supabase.from('service_rules').update(payload).eq('id', row.id).select().single()
      const { data, error } = await q
      if (!mounted.current) return
      if (error) {
        setErr(key, error.code === '23505' || /duplicate|unique/i.test(error.message)
          ? 'That weekday already has a service with this name.'
          : error.message)
      } else {
        const saved = toRow(data)
        setRows(rs => rs.map(r => (r.key === key ? saved : r)))
        setNotice({ kind: 'ok', text: 'Schedule saved.' })
        setWarning(maxPartyRef.current == null ? null : pacingWarning(saved.pacing_max_covers === '' ? null : Number(saved.pacing_max_covers), maxPartyRef.current))
      }
    } catch {
      if (mounted.current) setErr(key, 'Could not save. Check your connection and try again.')
    } finally {
      busyRef.current = false
      if (mounted.current) setBusyKey(null)
    }
  }

  const remove = async (key) => {
    if (busyRef.current) return
    const row = rows.find(r => r.key === key)
    if (!row) return
    setNotice(null)
    if (row.isNew) {
      setRows(rs => rs.filter(r => r.key !== key))
      setConfirmKey(null)
      return
    }
    busyRef.current = true
    setBusyKey(key)
    try {
      const { error } = await supabase.from('service_rules').delete().eq('id', row.id)
      if (!mounted.current) return
      if (error) setErr(key, error.message)
      else {
        setRows(rs => rs.filter(r => r.key !== key))
        setNotice({ kind: 'ok', text: 'Service deleted.' })
      }
      setConfirmKey(null)
    } catch {
      if (mounted.current) setErr(key, 'Could not delete. Check your connection and try again.')
    } finally {
      busyRef.current = false
      if (mounted.current) setBusyKey(null)
    }
  }

  return (
    <Section
      id="weekly-schedule"
      title="Weekly schedule"
      hint="Changes apply to future bookings only. Existing bookings are never changed or cancelled."
    >
      <Msg loading={loading} loadError={loadError} notice={notice} />
      {warning && <p role="status" className="text-sm my-2 text-amber-400">{warning}</p>}
      {!loading && !loadError && DAYS.map(([wd, name]) => {
        const dayRows = rows.filter(r => r.weekday === wd)
        return (
          <div key={wd} className="mb-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-sm uppercase tracking-wider text-white/70">
                {name}{dayRows.length === 0 && <span className="text-white/40 normal-case ml-2">Closed</span>}
              </h4>
              <button
                type="button" className={btn} disabled={busyKey !== null}
                onClick={() => setRows(rs => [...rs, newRow(wd)])}
              >
                Add service
              </button>
            </div>
            {dayRows.map(r => (
              <RuleRow
                key={r.key} row={r} busy={busyKey === r.key} error={rowErrors[r.key]}
                confirming={confirmKey === r.key}
                onChange={change} onSave={save} onDelete={remove}
                onAskDelete={(k) => (r.isNew ? remove(k) : setConfirmKey(k))}
                onCancelDelete={() => setConfirmKey(null)}
              />
            ))}
          </div>
        )
      })}
    </Section>
  )
}

/* ---------------- Tables ---------------- */

const toTableRow = (t) => ({
  key: t.id, id: t.id, number: t.number, seats: String(t.seats), active: !!t.active, isNew: false,
})
let tableTempCounter = 0
const newTableRow = () => ({
  key: `new-table-${++tableTempCounter}`, id: null, number: '', seats: '2', active: true, isNew: true,
})

function TableRow({ row, busy, error, confirming, onChange, onSave, onDelete, onAskDelete, onCancelDelete }) {
  const id = `table-${row.key}`
  return (
    <div className="border border-white/10 rounded-sm p-3 mt-2">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div>
          <label className={label} htmlFor={`${id}-number`}>Table</label>
          <input
            id={`${id}-number`} className={input} value={row.number} disabled={busy} maxLength={20}
            onChange={(e) => onChange(row.key, { number: e.target.value })}
          />
        </div>
        <div>
          <label className={label} htmlFor={`${id}-seats`}>Seats</label>
          <input
            id={`${id}-seats`} type="number" min="1" className={input} value={row.seats} disabled={busy}
            onChange={(e) => onChange(row.key, { seats: e.target.value })}
          />
        </div>
        <div className="flex items-end">
          <label className="flex items-center gap-2 text-sm pb-2">
            <input
              type="checkbox" checked={row.active} disabled={busy}
              onChange={(e) => onChange(row.key, { active: e.target.checked })}
            />
            Active
          </label>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" className={btn} disabled={busy} onClick={() => onSave(row.key)}>
          {row.isNew ? 'Add' : 'Save'}
        </button>
        {confirming ? (
          <span className="flex items-center gap-2 text-sm">
            Delete this table?
            <button type="button" className={btn} disabled={busy} onClick={() => onDelete(row.key)}>Yes</button>
            <button type="button" className={btn} disabled={busy} onClick={onCancelDelete}>No</button>
          </span>
        ) : (
          <button type="button" className={btn} disabled={busy} onClick={() => onAskDelete(row.key)}>
            {row.isNew ? 'Discard' : 'Delete'}
          </button>
        )}
      </div>
      {error && <p className="text-red-400 text-sm mt-2" role="alert">{error}</p>}
    </div>
  )
}

function Tables() {
  const mounted = useMounted()
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(null)
  const [notice, setNotice] = useState(null)
  const [rowErrors, setRowErrors] = useState({})
  const [busyKey, setBusyKey] = useState(null)
  const [confirmKey, setConfirmKey] = useState(null)
  const busyRef = useRef(false)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const { data, error } = await supabase.from('tables').select('*').order('number')
        if (cancelled) return
        if (error) setLoadError(error.message)
        else setRows((data || []).map(toTableRow))
      } catch {
        if (!cancelled) setLoadError('Could not load tables. Check your connection and try again.')
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [])

  const change = (key, patch) => setRows(rs => rs.map(r => (r.key === key ? { ...r, ...patch } : r)))
  const setErr = (key, text) => setRowErrors(e => ({ ...e, [key]: text }))

  const save = async (key) => {
    if (busyRef.current) return
    const row = rows.find(r => r.key === key)
    if (!row) return
    setNotice(null)
    const number = row.number.trim()
    const seats = num(row.seats)
    if (!number) { setErr(key, 'Give the table a number or name.'); return }
    if (!Number.isInteger(seats) || seats < 1) { setErr(key, 'Seats must be a whole number, 1 or more.'); return }
    const clash = rows.some(r => r.key !== key && r.active && row.active && r.number.trim().toLowerCase() === number.toLowerCase())
    if (clash) { setErr(key, 'Another active table already has this number.'); return }
    setErr(key, null)
    busyRef.current = true
    setBusyKey(key)
    try {
      const payload = { number, seats, active: row.active }
      const q = row.isNew
        ? supabase.from('tables').insert(payload).select().single()
        : supabase.from('tables').update(payload).eq('id', row.id).select().single()
      const { data, error } = await q
      if (!mounted.current) return
      if (error) {
        setErr(key, error.code === '23505' || /duplicate|unique/i.test(error.message)
          ? 'Another active table already has this number.'
          : error.message)
      } else {
        setRows(rs => rs.map(r => (r.key === key ? toTableRow(data) : r)))
        setNotice({ kind: 'ok', text: 'Table saved.' })
      }
    } catch {
      if (mounted.current) setErr(key, 'Could not save. Check your connection and try again.')
    } finally {
      busyRef.current = false
      if (mounted.current) setBusyKey(null)
    }
  }

  const remove = async (key) => {
    if (busyRef.current) return
    const row = rows.find(r => r.key === key)
    if (!row) return
    setNotice(null)
    if (row.isNew) {
      setRows(rs => rs.filter(r => r.key !== key))
      setConfirmKey(null)
      return
    }
    busyRef.current = true
    setBusyKey(key)
    try {
      const { error } = await supabase.from('tables').delete().eq('id', row.id)
      if (!mounted.current) return
      if (error) setErr(key, error.message)
      else {
        setRows(rs => rs.filter(r => r.key !== key))
        setNotice({ kind: 'ok', text: 'Table deleted. Any of its bookings are now unassigned, not deleted.' })
      }
      setConfirmKey(null)
    } catch {
      if (mounted.current) setErr(key, 'Could not delete. Check your connection and try again.')
    } finally {
      busyRef.current = false
      if (mounted.current) setBusyKey(null)
    }
  }

  return (
    <Section
      id="tables"
      title="Tables"
      hint="Used only for the day view's floor plan. Has no effect on how many online bookings are accepted — that's still controlled by Weekly schedule."
    >
      <Msg loading={loading} loadError={loadError} notice={notice} />
      {!loading && !loadError && (
        <>
          {rows.length === 0 && <p className="text-white/50 text-sm mb-2">No tables yet.</p>}
          {rows.map(r => (
            <TableRow
              key={r.key} row={r} busy={busyKey === r.key} error={rowErrors[r.key]}
              confirming={confirmKey === r.key}
              onChange={change} onSave={save} onDelete={remove}
              onAskDelete={(k) => (r.isNew ? remove(k) : setConfirmKey(k))}
              onCancelDelete={() => setConfirmKey(null)}
            />
          ))}
          <button
            type="button" className={`${btn} mt-3`} disabled={busyKey !== null}
            onClick={() => setRows(rs => [...rs, newTableRow()])}
          >
            Add table
          </button>
        </>
      )}
    </Section>
  )
}

/* ---------------- Table times ---------------- */

function TableTimes() {
  const mounted = useMounted()
  const [bands, setBands] = useState([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(null)
  const [notice, setNotice] = useState(null)
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const keyRef = useRef(0)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const { data, error } = await supabase.from('turn_times').select('*').order('min_guests')
        if (cancelled) return
        if (error) setLoadError(error.message)
        else setBands((data || []).map(b => ({
          key: ++keyRef.current, min_guests: String(b.min_guests), max_guests: String(b.max_guests), minutes: String(b.minutes),
        })))
      } catch {
        if (!cancelled) setLoadError('Could not load table times. Check your connection and try again.')
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [])

  const change = (key, k, v) => setBands(bs => bs.map(b => (b.key === key ? { ...b, [k]: v } : b)))

  const save = async () => {
    if (savingRef.current) return
    setNotice(null)
    const payload = bands.map(b => ({
      min_guests: num(b.min_guests), max_guests: num(b.max_guests), minutes: num(b.minutes),
    }))
    const problem = validateTurnBands(payload)
    if (problem) { setNotice({ kind: 'error', text: problem }); return }
    savingRef.current = true
    setSaving(true)
    try {
      const { error } = await supabase.rpc('admin_replace_turn_times', { p_bands: payload })
      if (!mounted.current) return
      if (error) {
        setNotice({
          kind: 'error',
          text: /invalid_turn_times/.test(error.message || '') ? 'Those bands are not valid.' : error.message,
        })
      } else setNotice({ kind: 'ok', text: 'Table times saved.' })
    } catch {
      if (mounted.current) setNotice({ kind: 'error', text: 'Could not save. Check your connection and try again.' })
    } finally {
      savingRef.current = false
      if (mounted.current) setSaving(false)
    }
  }

  return (
    <Section id="table-times" title="Table times" hint="How long a table is held, by party size. Bands must not overlap.">
      <Msg loading={loading} loadError={loadError} notice={notice} />
      {!loading && !loadError && (
        <>
          {bands.map((b, i) => (
            <div key={b.key} className="grid grid-cols-2 md:grid-cols-4 gap-3 items-end mb-2">
              {[['min_guests', 'From guests'], ['max_guests', 'To guests'], ['minutes', 'Table time (min)']].map(([k, text]) => (
                <div key={k}>
                  <label className={label} htmlFor={`band-${b.key}-${k}`}>{text}</label>
                  <input
                    id={`band-${b.key}-${k}`} type="number" className={input} value={b[k]} disabled={saving}
                    onChange={(e) => change(b.key, k, e.target.value)}
                  />
                </div>
              ))}
              <button
                type="button" className={btn} disabled={saving}
                aria-label={`Remove band ${i + 1}`}
                onClick={() => setBands(bs => bs.filter(x => x.key !== b.key))}
              >
                Remove
              </button>
            </div>
          ))}
          <div className="flex gap-2 mt-3">
            <button
              type="button" className={btn} disabled={saving}
              onClick={() => setBands(bs => [...bs, { key: ++keyRef.current, min_guests: '', max_guests: '', minutes: '' }])}
            >
              Add band
            </button>
            <button type="button" className={btn} disabled={saving} onClick={save}>
              {saving ? 'Saving…' : 'Save table times'}
            </button>
          </div>
        </>
      )}
    </Section>
  )
}

/* ---------------- Booking rules ---------------- */

// Grouped so the page reads as answers to questions, not a flat field dump.
const FIELD_GROUPS = [
  {
    title: 'When guests can book',
    hint: 'How far ahead, and how last-minute, an online booking is allowed.',
    fields: [
      ['booking_horizon_days', 'Booking horizon (days)'],
      ['cutoff_minutes', 'Minimum notice (minutes)'],
    ],
  },
  {
    title: 'Party sizes',
    hint: 'Above the online limit, guests are asked to call instead.',
    fields: [
      ['max_party_size_online', 'Largest party online'],
      ['large_party_threshold', 'Large party from'],
    ],
  },
  {
    title: 'Requests',
    hint: 'Every booking is a request you approve. Unanswered ones expire and free the table.',
    fields: [
      ['pending_hold_hours', 'Hold requests for (hours)'],
      ['response_sla_hours', 'Promised reply time (hours)'],
      ['max_pending_per_phone', 'Open requests per phone'],
    ],
  },
  {
    title: 'Advanced',
    hint: 'Rarely needed. Leave at 0 unless you know your no-show rate.',
    fields: [
      ['overbook_pct', 'Overbooking (%)'],
    ],
  },
]
const FIELDS = FIELD_GROUPS.flatMap(g => g.fields)

function BookingRules() {
  const mounted = useMounted()
  const [form, setForm] = useState(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(null)
  const [notice, setNotice] = useState(null)
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const { data, error } = await supabase.from('settings').select('*').eq('id', true).single()
        if (cancelled) return
        if (error) setLoadError(error.message)
        else {
          const f = { timezone: data.timezone || '' }
          for (const [k] of FIELDS) f[k] = String(data[k] ?? '')
          setForm(f)
        }
      } catch {
        if (!cancelled) setLoadError('Could not load booking rules. Check your connection and try again.')
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [])

  const save = async () => {
    if (savingRef.current || !form) return
    setNotice(null)
    const payload = { timezone: form.timezone.trim() }
    for (const [k] of FIELDS) payload[k] = num(form[k])
    const problem = validateSettings(payload)
    if (problem) { setNotice({ kind: 'error', text: problem }); return }
    savingRef.current = true
    setSaving(true)
    try {
      const { error } = await supabase.from('settings').update(payload).eq('id', true)
      if (!mounted.current) return
      if (error) setNotice({ kind: 'error', text: error.message })
      else setNotice({ kind: 'ok', text: 'Booking rules saved.' })
    } catch {
      if (mounted.current) setNotice({ kind: 'error', text: 'Could not save. Check your connection and try again.' })
    } finally {
      savingRef.current = false
      if (mounted.current) setSaving(false)
    }
  }

  return (
    <Section id="booking-rules" title="Booking rules">
      <Msg loading={loading} loadError={loadError} notice={notice} />
      {form && (
        <>
          <Group title="Timezone" hint="Used so “closed on Monday” means Monday here, not on a server somewhere else.">
            <div className="col-span-2 md:col-span-1">
              <label className={label} htmlFor="set-timezone">Timezone</label>
              <input
                id="set-timezone" className={input} value={form.timezone} disabled={saving}
                onChange={(e) => setForm(f => ({ ...f, timezone: e.target.value }))}
              />
            </div>
          </Group>
          {FIELD_GROUPS.map(g => (
            <Group key={g.title} title={g.title} hint={g.hint}>
              {g.fields.map(([k, text]) => (
                <div key={k}>
                  <label className={label} htmlFor={`set-${k}`}>{text}</label>
                  <input
                    id={`set-${k}`} type="number" className={input} value={form[k]} disabled={saving}
                    step={k === 'overbook_pct' ? 'any' : 1}
                    onChange={(e) => setForm(f => ({ ...f, [k]: e.target.value }))}
                  />
                </div>
              ))}
            </Group>
          ))}
          <p className="text-white/50 text-xs mt-1">
            Tip: keep “Promised reply time” equal to or shorter than “Hold requests for”, so guests are answered before their request expires.
          </p>
          <button type="button" className={`${btn} mt-3`} disabled={saving} onClick={save}>
            {saving ? 'Saving…' : 'Save booking rules'}
          </button>
        </>
      )}
    </Section>
  )
}

const JUMP_LINKS = [
  ['weekly-schedule', 'Weekly schedule'],
  ['tables', 'Tables'],
  ['table-times', 'Table times'],
  ['booking-rules', 'Booking rules'],
]

export default function Settings() {
  return (
    <AdminLayout>
      <h2 className="font-cormorant italic text-2xl mb-1">Settings</h2>
      <p className="text-white/50 text-sm mb-4">Weekly schedule, table times and booking rules.</p>
      <nav aria-label="Jump to section" className="flex flex-wrap gap-2 mb-6">
        {JUMP_LINKS.map(([id, text]) => (
          <a
            key={id} href={`#${id}`}
            className="text-xs uppercase tracking-wider border border-white/15 rounded-full px-3 py-1.5 text-white/70 hover:text-ardor-gold hover:border-ardor-gold/50"
          >
            {text}
          </a>
        ))}
      </nav>
      <WeeklySchedule />
      <Tables />
      <TableTimes />
      <BookingRules />
    </AdminLayout>
  )
}
