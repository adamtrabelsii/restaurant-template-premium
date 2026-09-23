// src/admin/AdminLayout.jsx
import { useEffect, useState } from 'react'
import { NavLink, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabaseClient'
import { countOpenRequests, REQUESTS_CHANGED_EVENT } from '../lib/adminApi'

export default function AdminLayout({ children }) {
  const navigate = useNavigate()
  const [email, setEmail] = useState('')

  const [pending, setPending] = useState(0)

  useEffect(() => {
    document.title = 'Admin · ARDOR'
    // The guest-site skip link (hard-coded Spanish in index.html) is not meant for the admin.
    const skip = document.querySelector('.skip-link')
    if (skip) skip.style.display = 'none'
    supabase.auth.getUser().then(({ data }) => setEmail(data.user?.email || ''))
    return () => { if (skip) skip.style.display = '' }
  }, [])

  useEffect(() => {
    let mounted = true
    // Same rule as the Requests list: lapsed pending rows are not counted.
    const loadCount = () =>
      countOpenRequests(supabase).then(count => { if (mounted) setPending(count) })
    loadCount()
    const refresh = setInterval(loadCount, 60000)
    window.addEventListener('focus', loadCount)
    window.addEventListener(REQUESTS_CHANGED_EVENT, loadCount)
    return () => {
      mounted = false
      clearInterval(refresh)
      window.removeEventListener('focus', loadCount)
      window.removeEventListener(REQUESTS_CHANGED_EVENT, loadCount)
    }
  }, [])

  async function handleLogout() {
    await supabase.auth.signOut()
    navigate('/admin/login', { replace: true })
  }

  return (
    <div className="min-h-screen bg-ardor-darker text-white">
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 sm:px-6 py-3 sm:py-4 border-b border-white/10">
        <h1 className="font-cormorant italic text-xl">ARDOR Admin</h1>
        <nav className="flex flex-wrap items-center gap-x-4 sm:gap-x-5 gap-y-1 text-xs order-3 sm:order-none w-full sm:w-auto uppercase tracking-wider">
          <NavLink to="/admin" end className={({ isActive }) => (isActive ? 'text-ardor-gold' : 'text-white/50 hover:text-white')}>
            Requests{pending > 0 && <><span className="ml-2 bg-ardor-red text-white rounded-full px-2 py-0.5 text-[10px]" aria-hidden="true">{pending}</span><span className="sr-only">{pending} pending {pending === 1 ? 'request' : 'requests'}</span></>}
          </NavLink>
          <NavLink to="/admin/bookings" className={({ isActive }) => (isActive ? 'text-ardor-gold' : 'text-white/50 hover:text-white')}>All bookings</NavLink>
          <NavLink to="/admin/calendar" className={({ isActive }) => (isActive ? 'text-ardor-gold' : 'text-white/50 hover:text-white')}>Calendar</NavLink>
          <NavLink to="/admin/settings" className={({ isActive }) => (isActive ? 'text-ardor-gold' : 'text-white/50 hover:text-white')}>Settings</NavLink>
        </nav>
        <div className="flex items-center gap-3 sm:gap-4 text-xs text-white/50 min-w-0">
          <span className="truncate max-w-[180px] sm:max-w-none">{email}</span>
          <button onClick={handleLogout} className="uppercase tracking-wider hover:text-ardor-gold cursor-pointer min-h-[36px]">Log out</button>
        </div>
      </header>
      <main className="p-4 sm:p-6 min-w-0">{children}</main>
    </div>
  )
}
