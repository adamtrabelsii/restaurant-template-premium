// api/reservation-decision.js
import { createClient } from '@supabase/supabase-js'
import { Resend } from 'resend'
import { createDecisionHandler } from './_lib/decisionHandler.js'

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)
const resend = new Resend(process.env.RESEND_API_KEY)

export default createDecisionHandler({ supabase, resend, env: process.env })
