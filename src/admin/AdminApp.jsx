// src/admin/AdminApp.jsx
import { Routes, Route } from 'react-router-dom'
import Login from './Login'
import RequireAuth from './RequireAuth'

export default function AdminApp() {
  return (
    <Routes>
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
