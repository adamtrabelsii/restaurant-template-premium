// src/admin/AdminApp.jsx
import { Routes, Route } from 'react-router-dom'
import Login from './Login'
import RequireAuth from './RequireAuth'

export default function AdminApp() {
  return (
    <Routes>
      {/* Invariant: "login" must stay outside the RequireAuth-wrapped "*" route below,
          otherwise an unauthenticated visit to /admin/login would itself redirect to
          /admin/login, creating a login <-> dashboard redirect loop. */}
      <Route path="login" element={<Login />} />
      <Route
        path="*"
        element={
          <RequireAuth>
            <div style={{ padding: 40, color: 'white', background: '#0C0A09', minHeight: '100vh' }}>
              Logged in — dashboard coming in the next task.
            </div>
          </RequireAuth>
        }
      />
    </Routes>
  )
}
