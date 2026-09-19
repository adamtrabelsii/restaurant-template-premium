// src/admin/AdminLayout.jsx
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabaseClient'

export default function AdminLayout({ children }) {
  const navigate = useNavigate()
  const [email, setEmail] = useState('')

  useEffect(() => {
    document.title = 'Admin · ARDOR'
    supabase.auth.getUser().then(({ data }) => setEmail(data.user?.email || ''))
  }, [])

  async function handleLogout() {
    await supabase.auth.signOut()
    navigate('/admin/login', { replace: true })
  }

  return (
    <div className="min-h-screen bg-ardor-darker text-white">
      <header className="flex items-center justify-between px-6 py-4 border-b border-white/10">
        <h1 className="font-cormorant italic text-xl">ARDOR Admin</h1>
        <div className="flex items-center gap-4 text-xs text-white/50">
          <span>{email}</span>
          <button onClick={handleLogout} className="uppercase tracking-wider hover:text-ardor-gold cursor-pointer">Log out</button>
        </div>
      </header>
      <main className="p-6">{children}</main>
    </div>
  )
}
