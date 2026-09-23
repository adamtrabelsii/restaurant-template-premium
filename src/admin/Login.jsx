// src/admin/Login.jsx
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabaseClient'

export default function Login() {
  const navigate = useNavigate()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    const skip = document.querySelector('.skip-link')
    if (skip) skip.style.display = 'none'
    return () => { if (skip) skip.style.display = '' }
  }, [])

  async function handleSubmit(e) {
    e.preventDefault()
    setLoading(true)
    setError(null)
    const { error: signInError } = await supabase.auth.signInWithPassword({ email, password })
    setLoading(false)
    if (signInError) {
      setError('Incorrect email or password.')
      return
    }
    navigate('/admin', { replace: true })
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-ardor-darker px-6">
      <form onSubmit={handleSubmit} className="w-full max-w-sm glass rounded-sm p-8 space-y-5">
        <h1 className="font-cormorant italic text-2xl text-white mb-2">ARDOR Admin</h1>
        <div>
          <label htmlFor="admin-email" className="block text-xs uppercase tracking-wider text-white/50 mb-2">Email</label>
          <input
            id="admin-email" type="email" required autoComplete="username"
            value={email} onChange={e => setEmail(e.target.value)}
            className="w-full bg-transparent border-b border-white/15 text-white text-sm py-2 outline-none focus:border-ardor-gold"
          />
        </div>
        <div>
          <label htmlFor="admin-password" className="block text-xs uppercase tracking-wider text-white/50 mb-2">Password</label>
          <input
            id="admin-password" type="password" required autoComplete="current-password"
            value={password} onChange={e => setPassword(e.target.value)}
            className="w-full bg-transparent border-b border-white/15 text-white text-sm py-2 outline-none focus:border-ardor-gold"
          />
        </div>
        {error && <p role="alert" className="text-xs text-ardor-red">{error}</p>}
        <button
          type="submit" disabled={loading}
          className="w-full bg-ardor-gold text-ardor-darker text-xs uppercase tracking-wider font-medium py-3 rounded-sm disabled:opacity-50 cursor-pointer"
        >
          {loading ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </div>
  )
}
