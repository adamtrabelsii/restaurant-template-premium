// api/cron/expire-pending.js
import { createClient } from '@supabase/supabase-js'
import { Resend } from 'resend'
import { createExpireHandler } from '../_lib/expireHandler.js'

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)
const resend = new Resend(process.env.RESEND_API_KEY)

export default createExpireHandler({ supabase, resend, env: process.env })
