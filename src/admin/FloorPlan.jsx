// src/admin/FloorPlan.jsx
//
// Hour-by-table view of one day's bookings, for staff to organise seating.
// This is a staff tool only: it has zero effect on the online booking
// capacity engine (check_capacity / effective_services / request_reservation
// — Phases 2-4 are not touched by anything in this file). Dragging a booking
// (added in a later task) writes directly to `reservations`, the same
// direct-update pattern AddEditModal.jsx already uses for staff edits.
import { useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabaseClient'
import { toMinutes, toHHMM } from '../lib/schedule'
import { turnMinutesFor, tableConflicts } from '../lib/adminSchedule'

const MIN_PX_PER_MINUTE = 2.2 // floor, so a short-range day is still readable
const BLOCK_MIN_WIDTH = 64

function useMounted() {
  const ref = useRef(true)
  useEffect(() => {
    ref.current = true
    return () => { ref.current = false }
  }, [])
  return ref
}

export default function FloorPlan({ date, services, bookings, isPast, onSaved }) {
  const mounted = useMounted()
  const [tables, setTables] = useState([])
  const [bands, setBands] = useState([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(null)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const [tb, tt] = await Promise.all([
          supabase.from('tables').select('*').eq('active', true).order('number'),
          supabase.from('turn_times').select('*').order('min_guests'),
        ])
        if (cancelled) return
        if (tb.error) { setLoadError(tb.error.message); return }
        if (tt.error) { setLoadError(tt.error.message); return }
        setLoadError(null)
        setTables(tb.data || [])
        setBands(tt.data || [])
      } catch {
        if (!cancelled) setLoadError('Could not load the floor plan. Check your connection and try again.')
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [date])

  // The day's time range: earliest first_seating to latest last_seating
  // across every open service (already computed by DayPanel's own
  // effective_services call — this component just reads it).
  const range = useMemo(() => {
    if (!services || services.length === 0) return null
    const starts = services.map(s => toMinutes(s.first_seating))
    const ends = services.map(s => toMinutes(s.last_seating))
    return { start: Math.min(...starts), end: Math.max(...ends) }
  }, [services])

  // Each active booking annotated with its computed occupancy window, so
  // rendering and conflict-checking both use the same numbers.
  const positioned = useMemo(() => (bookings || []).map(b => {
    const startMinutes = toMinutes(b.time)
    const duration = turnMinutesFor(b.guests, bands)
    return { ...b, startMinutes, endMinutes: startMinutes + duration, duration }
  }), [bookings, bands])

  const hourMarks = useMemo(() => {
    if (!range) return []
    const marks = []
    const firstHour = Math.ceil(range.start / 60) * 60
    for (let m = firstHour; m <= range.end; m += 60) marks.push(m)
    return marks
  }, [range])

  if (loading) return <p className="text-white/50 text-sm">Loading…</p>
  if (loadError) return <p role="alert" className="text-ardor-red text-sm">{loadError}</p>
  if (!range) return <p className="text-sm text-white/50">This day is closed — no floor plan to show.</p>
  if (tables.length === 0) {
    return <p className="text-sm text-white/50">No tables yet. Add tables in Settings to use the floor plan.</p>
  }

  const totalMinutes = range.end - range.start
  const pixelsPerMinute = MIN_PX_PER_MINUTE
  const gridWidth = totalMinutes * pixelsPerMinute

  const rows = [
    { id: null, number: 'Unassigned', seats: null },
    ...tables,
  ]

  const block = (b) => {
    const left = (b.startMinutes - range.start) * pixelsPerMinute
    const width = Math.max(BLOCK_MIN_WIDTH, b.duration * pixelsPerMinute)
    const conflicted = tableConflicts(positioned, b.table_id, b.startMinutes, b.endMinutes, b.id).length > 0
    return (
      <div
        key={b.id}
        className={`absolute top-1 bottom-1 rounded-sm px-2 py-1 text-xs overflow-hidden bg-ardor-gold/20 border ${conflicted ? 'border-ardor-red' : 'border-ardor-gold/40'}`}
        style={{ left, width }}
        title={`${b.name} · ${b.guests} ${b.guests === 1 ? 'guest' : 'guests'} · ${toHHMM(b.startMinutes)}–${toHHMM(b.endMinutes)}`}
      >
        <div className="font-medium truncate">{b.name}</div>
        <div className="text-white/60 truncate">{toHHMM(b.startMinutes)} · {b.guests}g</div>
      </div>
    )
  }

  return (
    <div>
      {isPast && <p className="text-sm text-ardor-gold mb-3">This date has passed. The floor plan is read-only.</p>}
      <div className="overflow-x-auto">
        <div style={{ minWidth: gridWidth + 140 }}>
          <div className="flex">
            <div className="w-[140px] shrink-0" />
            <div className="relative flex-1" style={{ height: 24 }}>
              {hourMarks.map(m => (
                <div key={m} className="absolute top-0 text-[10px] text-white/40" style={{ left: (m - range.start) * pixelsPerMinute }}>
                  {toHHMM(m)}
                </div>
              ))}
            </div>
          </div>
          {rows.map(row => (
            <div key={row.id ?? 'unassigned'} className="flex border-t border-white/10">
              <div className="w-[140px] shrink-0 py-3 pr-2 text-xs">
                <div className="font-medium">{row.id ? `Table ${row.number}` : 'Unassigned'}</div>
                {row.seats != null && <div className="text-white/40">{row.seats} seats</div>}
              </div>
              <div className="relative flex-1" style={{ height: 56 }}>
                {positioned.filter(b => (row.id === null ? !b.table_id : b.table_id === row.id)).map(block)}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
