// src/admin/Dashboard.jsx
import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabaseClient'
import AdminLayout from './AdminLayout'
import AddEditModal from './AddEditModal'
import { decideReservation, describeDecision, notifyRequestsChanged } from '../lib/adminApi'
import { MANUAL_STATUSES, STATUSES } from './constants'

const todayLocal = () => new Date().toLocaleDateString('en-CA')

export default function Dashboard() {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [notice, setNotice] = useState(null)
  const [dateFilter, setDateFilter] = useState('upcoming')
  const [statusFilter, setStatusFilter] = useState('all')
  const [customDate, setCustomDate] = useState(todayLocal())
  const [modalRow, setModalRow] = useState(null) // null = closed, {} = new, {...} = edit

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    let query = supabase.from('reservations').select('*').order('date', { ascending: true }).order('time', { ascending: true })

    if (dateFilter === 'upcoming') {
      query = query.gte('date', todayLocal())
    } else if (dateFilter === 'past') {
      query = query.lt('date', todayLocal())
    } else if (dateFilter === 'custom') {
      query = query.eq('date', customDate)
    }
    if (statusFilter !== 'all') {
      query = query.eq('status', statusFilter)
    }

    const { data, error: fetchError } = await query
    if (fetchError) {
      setError(fetchError.message)
    } else {
      setRows(data || [])
    }
    setLoading(false)
  }, [dateFilter, statusFilter, customDate])

  useEffect(() => { load() }, [load])

  async function updateStatus(row, status) {
    setNotice(null)
    // Approving/declining a pending request must go through the server so the guest is emailed.
    if (row.status === 'pending' && (status === 'confirmed' || status === 'declined')) {
      const action = status === 'confirmed' ? 'approve' : 'decline'
      let reason
      if (action === 'decline') {
        const answer = window.prompt('Reason for the guest (optional)')
        if (answer === null) {
          load() // cancelled: abort and reset the select
          return
        }
        reason = answer || undefined
      }
      const result = await decideReservation(supabase, row.id, action, reason)
      await load() // load() clears `error`, so set the message afterwards
      notifyRequestsChanged()
      if (result.ok) setNotice(describeDecision(action, result, row))
      else setError(describeDecision(action, result, row))
      return
    }
    const { error } = await supabase.from('reservations').update({ status }).eq('id', row.id)
    if (error) {
      setError(error.message)
      return
    }
    load()
    notifyRequestsChanged()
  }

  async function deleteRow(id) {
    if (!window.confirm('Delete this reservation?')) return
    const { error } = await supabase.from('reservations').delete().eq('id', id)
    if (error) {
      setError(error.message)
      return
    }
    load()
    notifyRequestsChanged()
  }

  return (
    <AdminLayout>
      <div className="flex flex-wrap items-center gap-3 mb-6">
        <select value={dateFilter} onChange={e => setDateFilter(e.target.value)} className="bg-ardor-mid border border-white/10 text-sm px-3 py-2 rounded-sm">
          <option value="upcoming">Upcoming</option>
          <option value="past">Past</option>
          <option value="custom">Specific date</option>
          <option value="all">All dates</option>
        </select>
        {dateFilter === 'custom' && (
          <input type="date" value={customDate} onChange={e => setCustomDate(e.target.value)} className="bg-ardor-mid border border-white/10 text-sm px-3 py-2 rounded-sm [color-scheme:dark]" />
        )}
        <select value={statusFilter} onChange={e => setStatusFilter(e.target.value)} className="bg-ardor-mid border border-white/10 text-sm px-3 py-2 rounded-sm">
          <option value="all">All statuses</option>
          {STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
        </select>
        <button onClick={() => setModalRow({})} className="ml-auto bg-ardor-gold text-ardor-darker text-xs uppercase tracking-wider font-medium px-4 py-2 rounded-sm cursor-pointer">
          + Add reservation
        </button>
      </div>

      {notice && <p role="status" className="text-sm mb-4 text-ardor-gold">{notice}</p>}
      {loading && <p className="text-white/50 text-sm">Loading…</p>}
      {error && <p role="alert" className="text-ardor-red text-sm">{error}</p>}
      {!loading && !error && rows.length === 0 && <p className="text-white/50 text-sm">No reservations found.</p>}

      {!loading && rows.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-white/40 uppercase text-[10px] tracking-wider border-b border-white/10">
                <th className="py-2 pr-4">Date</th>
                <th className="py-2 pr-4">Time</th>
                <th className="py-2 pr-4">Guests</th>
                <th className="py-2 pr-4">Name</th>
                <th className="py-2 pr-4">Phone</th>
                <th className="py-2 pr-4">Email</th>
                <th className="py-2 pr-4">Notes</th>
                <th className="py-2 pr-4">Status</th>
                <th className="py-2 pr-4">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.id} className="border-b border-white/5">
                  <td className="py-2 pr-4 tabular">{r.date}</td>
                  <td className="py-2 pr-4 tabular">{r.time}</td>
                  <td className="py-2 pr-4 tabular">{r.guests}</td>
                  <td className="py-2 pr-4">{r.name}</td>
                  <td className="py-2 pr-4 tabular">{r.phone}</td>
                  <td className="py-2 pr-4">{r.email || '—'}</td>
                  <td className="py-2 pr-4 max-w-[200px] truncate" title={r.notes || ''}>{r.notes || '—'}</td>
                  <td className="py-2 pr-4">
                    <select
                      value={r.status}
                      onChange={e => updateStatus(r, e.target.value)}
                      className="bg-ardor-mid border border-white/10 text-xs px-2 py-1 rounded-sm"
                    >
                      {(MANUAL_STATUSES.includes(r.status) ? MANUAL_STATUSES : [...MANUAL_STATUSES, r.status]).map(s => <option key={s} value={s}>{s}</option>)}
                    </select>
                  </td>
                  <td className="py-2 pr-4 whitespace-nowrap">
                    <button onClick={() => setModalRow(r)} className="text-ardor-gold hover:underline cursor-pointer mr-3">Edit</button>
                    <button onClick={() => deleteRow(r.id)} className="text-ardor-red hover:underline cursor-pointer">Delete</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {modalRow !== null && (
        <AddEditModal
          initial={modalRow}
          onClose={() => setModalRow(null)}
          onSaved={async () => { await load(); notifyRequestsChanged(); setModalRow(null) }}
        />
      )}
    </AdminLayout>
  )
}
