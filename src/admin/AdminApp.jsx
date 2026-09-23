// src/admin/AdminApp.jsx
import { Routes, Route } from 'react-router-dom'
import Login from './Login'
import Dashboard from './Dashboard'
import Requests from './Requests'
import Calendar from './Calendar'
import Settings from './Settings'
import RequireAuth from './RequireAuth'

export default function AdminApp() {
  return (
    <Routes>
      {/* Invariant: "login" must stay outside the RequireAuth-wrapped "*" route below,
          otherwise an unauthenticated visit to /admin/login would itself redirect to
          /admin/login, creating a login <-> dashboard redirect loop. */}
      <Route path="login" element={<Login />} />
      <Route path="bookings" element={<RequireAuth><Dashboard /></RequireAuth>} />
      <Route path="calendar" element={<RequireAuth><Calendar /></RequireAuth>} />
      <Route path="settings" element={<RequireAuth><Settings /></RequireAuth>} />
      <Route path="*" element={<RequireAuth><Requests /></RequireAuth>} />
    </Routes>
  )
}
