// src/admin/RequireAuth.jsx
import { useEffect, useState } from 'react'
import { Navigate } from 'react-router-dom'
import { supabase } from '../lib/supabaseClient'

export default function RequireAuth({ children }) {
  const [status, setStatus] = useState('checking') // checking | in | out

  useEffect(() => {
    let mounted = true
    // onAuthStateChange fires once immediately on subscribe with an
    // INITIAL_SESSION event carrying the current session, then again on
    // every subsequent auth change — so this single subscription covers
    // both the initial check and ongoing changes with no separate
    // getSession() call (which could otherwise race and overwrite a
    // fresher state with a stale one).
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!mounted) return
      setStatus(session ? 'in' : 'out')
    })
    return () => {
      mounted = false
      sub.subscription.unsubscribe()
    }
  }, [])

  if (status === 'checking') {
    return <div role="status" className="min-h-screen flex items-center justify-center bg-ardor-darker text-white/50 font-montserrat text-sm">Loading…</div>
  }
  if (status === 'out') {
    return <Navigate to="/admin/login" replace />
  }
  return children
}
