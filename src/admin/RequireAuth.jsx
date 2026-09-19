// src/admin/RequireAuth.jsx
import { useEffect, useState } from 'react'
import { Navigate } from 'react-router-dom'
import { supabase } from '../lib/supabaseClient'

export default function RequireAuth({ children }) {
  const [status, setStatus] = useState('checking') // checking | in | out

  useEffect(() => {
    let mounted = true
    supabase.auth.getSession().then(({ data }) => {
      if (!mounted) return
      setStatus(data.session ? 'in' : 'out')
    })
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      setStatus(session ? 'in' : 'out')
    })
    return () => {
      mounted = false
      sub.subscription.unsubscribe()
    }
  }, [])

  if (status === 'checking') {
    return <div className="min-h-screen flex items-center justify-center bg-ardor-darker text-white/50 font-montserrat text-sm">Loading…</div>
  }
  if (status === 'out') {
    return <Navigate to="/admin/login" replace />
  }
  return children
}
