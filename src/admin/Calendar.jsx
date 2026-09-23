// src/admin/Calendar.jsx
import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabaseClient'
import AdminLayout from './AdminLayout'
import DayPanel from './DayPanel'
import { monthBounds, shiftMonth, monthGrid } from '../lib/adminSchedule'

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

function currentMonth() {
  const now = new Date()
  return { year: now.getFullYear(), month: now.getMonth() + 1 }
}

function fillClass(ratio) {
  if (ratio >= 1) return 'bg-ardor-red'
  if (ratio >= 0.7) return 'bg-amber-400'
  return 'bg-white/40'
}

function dayLabel(date, row) {
  const [y, m, d] = date.split('-').map(Number)
  const name = new Date(y, m - 1, d).toLocaleDateString('en', { weekday: 'long', day: 'numeric', month: 'long' })
  if (!row) return name
  const parts = [row.is_open ? `open, ${row.peak_covers} of ${row.capacity} seats at peak` : 'closed']
  if (row.request_count > 0) parts.push(`${row.request_count} ${row.request_count === 1 ? 'request' : 'requests'}`)
  if (row.overridden) parts.push('changed')
  return `${name}: ${parts.join(', ')}`
}

export default function Calendar() {
  const [{ year, month }, setYM] = useState(currentMonth)
  const [days, setDays] = useState({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [selected, setSelected] = useState(null)
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    let cancelled = false
    const { from, to } = monthBounds(year, month)
    setLoading(true)
    supabase.rpc('admin_month_overview', { p_from: from, p_to: to }).then(({ data, error: err }) => {
      if (cancelled) return
      if (err) {
        setError(err.message)
      } else {
        setError(null)
        const map = {}
        for (const r of data || []) map[r.day] = r
        setDays(map)
      }
      setLoading(false)
    }, () => {
      if (cancelled) return
      setError('Could not load the calendar. Check your connection and try again.')
      setLoading(false)
    })
    return () => { cancelled = true }
  }, [year, month, reloadKey])

  const reload = useCallback(() => setReloadKey(k => k + 1), [])
  const title = new Date(year, month - 1, 1).toLocaleDateString('en', { month: 'long', year: 'numeric' })
  const btn = 'text-xs uppercase tracking-wider px-3 py-2 rounded-sm border border-white/20 text-white/70 hover:text-white cursor-pointer'

  return (
    <AdminLayout>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <h2 className="font-cormorant italic text-2xl">{title}</h2>
        <div className="flex gap-2">
          <button type="button" className={btn} onClick={() => setYM(shiftMonth(year, month, -1))}>Previous</button>
          <button type="button" className={btn} onClick={() => setYM(currentMonth())}>Today</button>
          <button type="button" className={btn} onClick={() => setYM(shiftMonth(year, month, 1))}>Next</button>
        </div>
      </div>

      {error && <p role="alert" className="text-ardor-red text-sm mb-3">{error}</p>}
      {loading && <p role="status" className="text-white/50 text-sm mb-3">Loading…</p>}

      <div className="grid grid-cols-7 gap-1 text-[10px] uppercase tracking-wider text-white/50 mb-1">
        {WEEKDAYS.map(w => <div key={w} className="px-1">{w}</div>)}
      </div>
      <div className="grid grid-cols-7 gap-1">
        {monthGrid(year, month).flat().map((cell, i) => {
          if (!cell.date) return <div key={`pad-${i}`} />
          const row = days[cell.date]
          const closed = row && !row.is_open
          const ratio = row && row.is_open && row.capacity > 0 ? row.peak_covers / row.capacity : 0
          const isSel = selected === cell.date
          return (
            <button
              key={cell.date} type="button" onClick={() => setSelected(cell.date)}
              aria-label={dayLabel(cell.date, row)} aria-pressed={isSel}
              className={`text-left min-h-[76px] p-2 rounded-sm border bg-ardor-mid cursor-pointer ${isSel ? 'border-ardor-gold' : 'border-white/10 hover:border-white/30'} ${closed ? 'opacity-50' : ''}`}
            >
              <div className="flex items-start justify-between">
                <span className="text-sm tabular">{Number(cell.date.slice(8))}</span>
                {row && row.request_count > 0 && (
                  <span className="bg-ardor-red text-white rounded-full px-1.5 text-[10px]" aria-hidden="true">{row.request_count} req</span>
                )}
              </div>
              {row && (closed
                ? <div className="text-[11px] text-white/50 mt-1">Closed</div>
                : (
                  <div className="mt-1">
                    <div className="text-[11px] tabular text-white/70">{row.peak_covers}/{row.capacity}</div>
                    <div className="h-1 bg-white/10 rounded-full mt-1" aria-hidden="true">
                      <div className={`h-1 rounded-full ${fillClass(ratio)}`} style={{ width: `${Math.min(100, Math.round(ratio * 100))}%` }} />
                    </div>
                  </div>
                ))}
              {row && row.overridden && <div className="text-[10px] uppercase tracking-wider text-ardor-gold mt-1">Changed</div>}
            </button>
          )
        })}
      </div>

      <p className="text-xs text-white/50 mt-3">
        Numbers show seats booked at the busiest time / capacity. Bar: grey under 70%, amber 70-99%, red full.
        "req" is pending requests; "Changed" marks a date with a closure, new hours, capacity change or blocked seats.
      </p>

      {selected && (
        <DayPanel key={selected} date={selected} onClose={() => setSelected(null)} onChanged={reload} />
      )}
    </AdminLayout>
  )
}
