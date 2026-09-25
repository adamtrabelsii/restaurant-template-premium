// src/admin/FloorPlan.jsx
//
// Hour-by-table view of one day's bookings, for staff to organise seating.
// This is a staff tool only: it has zero effect on the online booking
// capacity engine (check_capacity / effective_services / request_reservation
// — Phases 2-4 are not touched by anything in this file). Dragging a booking
// (added in a later task) writes directly to `reservations`, the same
// direct-update pattern AddEditModal.jsx already uses for staff edits.
import { useEffect, useMemo, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import { supabase } from '../lib/supabaseClient'
import { toMinutes, toHHMM } from '../lib/schedule'
import { turnMinutesFor, tableConflicts } from '../lib/adminSchedule'
import AddEditModal from './AddEditModal'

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
  const [warning, setWarning] = useState(null)
  const [editing, setEditing] = useState(null) // the booking object, or null
  const [canDrag, setCanDrag] = useState(false)
  // Bumped on every completed drag gesture (whether or not it changed the booking's
  // table/time) and folded into each block's key below, so the dragged element always
  // fully remounts after a drop — clearing framer-motion's internal drag transform
  // instead of stacking it on top of the freshly computed `left` position.
  const [dragTick, setDragTick] = useState(0)
  const gridRef = useRef(null)
  const timelineRef = useRef(null) // the timeline area (excludes the 140px row-label column), for accurate x -> minutes conversion
  const rowRefs = useRef({}) // rowKey -> element
  const pressStartRef = useRef(null) // { x, y } at pointerdown, to tell a click from a drag independent of framer-motion's own drag-threshold state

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

  useEffect(() => {
    setCanDrag(typeof window !== 'undefined' && window.matchMedia?.('(pointer: fine)').matches === true)
  }, [])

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

  const SNAP_MINUTES = 15
  const snap = (minutes) => Math.round(minutes / SNAP_MINUTES) * SNAP_MINUTES
  const rowKey = (id) => id ?? 'unassigned'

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

  async function handleDrop(b, clientX, clientY) {
    // Use the timeline area's own rect, not the outer grid's — the grid also contains the
    // 140px row-label column, and using the grid's left edge here under-subtracts by that
    // width (and ignores horizontal scroll), landing drops ~64 minutes later than dropped.
    const timeline = timelineRef.current
    if (!timeline) return
    const timelineRect = timeline.getBoundingClientRect()
    const newMinutesRaw = range.start + (clientX - timelineRect.left) / pixelsPerMinute
    const newMinutes = Math.max(range.start, Math.min(range.end, snap(newMinutesRaw)))
    const newTime = toHHMM(newMinutes)

    let newTableId = b.table_id ?? null
    for (const row of rows) {
      const el = rowRefs.current[rowKey(row.id)]
      if (!el) continue
      const r = el.getBoundingClientRect()
      if (clientY >= r.top && clientY <= r.bottom) { newTableId = row.id; break }
    }

    if (newTableId === (b.table_id ?? null) && newTime === b.time) return // no-op drag

    const duration = turnMinutesFor(b.guests, bands)
    const newStart = newMinutes
    const newEnd = newMinutes + duration
    const conflicts = tableConflicts(
      positioned.map(x => (x.id === b.id ? { ...x, table_id: newTableId, startMinutes: newStart, endMinutes: newEnd } : x)),
      newTableId, newStart, newEnd, b.id,
    )

    const { error } = await supabase.from('reservations').update({ table_id: newTableId, time: newTime }).eq('id', b.id)
    if (error) {
      setWarning(`Could not move ${b.name}: ${error.message}`)
      return
    }
    if (conflicts.length > 0) {
      const names = conflicts.map(c => `${c.name} (${toHHMM(c.startMinutes)})`).join(', ')
      const tableLabel = tables.find(t => t.id === newTableId)?.number
      setWarning(`Table ${tableLabel ?? '—'} now has an overlapping booking: ${names}. Nothing was blocked — double-check by eye.`)
    } else {
      setWarning(null)
    }
    onSaved?.()
  }

  const block = (b) => {
    const left = (b.startMinutes - range.start) * pixelsPerMinute
    const width = Math.max(BLOCK_MIN_WIDTH, b.duration * pixelsPerMinute)
    const conflicted = tableConflicts(positioned, b.table_id, b.startMinutes, b.endMinutes, b.id).length > 0
    const draggable = canDrag && !isPast
    const content = (
      <>
        <div className="font-medium truncate">{b.name}</div>
        <div className="text-white/60 truncate">{toHHMM(b.startMinutes)} · {b.guests}g</div>
      </>
    )
    const className = `absolute top-1 bottom-1 rounded-sm px-2 py-1 text-xs overflow-hidden bg-ardor-gold/20 border ${conflicted ? 'border-ardor-red' : 'border-ardor-gold/40'} ${draggable ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'}`
    const title = `${b.name} · ${b.guests} ${b.guests === 1 ? 'guest' : 'guests'} · ${toHHMM(b.startMinutes)}–${toHHMM(b.endMinutes)}`

    if (!draggable) {
      return (
        <button key={b.id} type="button" className={`${className} text-left`} style={{ left, width }} title={title} onClick={() => setEditing(b)}>
          {content}
        </button>
      )
    }

    // framer-motion only calls onDragEnd once its own PanSession has registered an actual
    // drag (its internal `isDragging` flag, set after movement passes framer's own ~3px
    // threshold — see node_modules/framer-motion's drag controls `stop()`: it bails out
    // before invoking onDragEnd when that flag is false). A stationary click never crosses
    // that threshold, so onDragEnd never fires for it and a "moved" check placed inside
    // onDragEnd alone can't open the modal on click. So: track the pointerdown position
    // ourselves and use a plain onClick (which always fires on mouseup-over-same-element,
    // independent of framer's drag state) to tell a click from a drag.
    return (
      <motion.div
        // Keyed on position and dragTick, not just id: after a drop, framer-motion
        // keeps its internal drag x/y transform on the same DOM node once React
        // reuses it, so the new `left` position lands stacked on top of the
        // leftover drag offset instead of replacing it. Changing the key forces a
        // clean remount at the correct spot instead of a stale, drifted one — for
        // both an actual move (table/time changed) and a drop back near its start.
        key={`${b.id}:${b.table_id ?? 'u'}:${b.time}:${dragTick}`}
        className={className}
        style={{ left, width }}
        title={title}
        drag
        dragMomentum={false}
        dragElastic={0}
        dragConstraints={gridRef}
        onPointerDown={(e) => { pressStartRef.current = { x: e.clientX, y: e.clientY } }}
        onClick={(e) => {
          const start = pressStartRef.current
          const moved = start ? Math.hypot(e.clientX - start.x, e.clientY - start.y) > 5 : false
          if (!moved) setEditing(b)
        }}
        onDragEnd={(event, info) => {
          setDragTick(t => t + 1)
          const point = 'clientX' in event ? event : (event.changedTouches?.[0] || info.point)
          handleDrop(b, point.clientX ?? info.point.x, point.clientY ?? info.point.y)
        }}
      >
        {content}
      </motion.div>
    )
  }

  return (
    <div>
      {isPast && <p className="text-sm text-ardor-gold mb-3">This date has passed. The floor plan is read-only.</p>}
      {warning && (
        <p role="alert" className="text-sm text-amber-400 mb-3">
          {warning}
          <button type="button" className="ml-2 underline cursor-pointer" onClick={() => setWarning(null)}>Dismiss</button>
        </p>
      )}
      {!canDrag && <p className="text-xs text-white/40 mb-2">Drag-and-drop needs a mouse. Tap a booking to edit it instead.</p>}
      <div className="overflow-x-auto" ref={gridRef}>
        <div style={{ minWidth: gridWidth + 140 }}>
          <div className="flex">
            <div className="w-[140px] shrink-0" />
            <div className="relative flex-1" ref={timelineRef} style={{ height: 24 }}>
              {hourMarks.map(m => (
                <div key={m} className="absolute top-0 text-[10px] text-white/40" style={{ left: (m - range.start) * pixelsPerMinute }}>
                  {toHHMM(m)}
                </div>
              ))}
            </div>
          </div>
          {rows.map(row => (
            <div key={rowKey(row.id)} className="flex border-t border-white/10" ref={(el) => { rowRefs.current[rowKey(row.id)] = el }}>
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
      {editing && (
        <AddEditModal
          initial={editing}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); onSaved?.() }}
        />
      )}
    </div>
  )
}
