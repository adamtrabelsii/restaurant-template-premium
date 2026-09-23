// src/admin/constants.js
export const STATUSES = ['pending', 'confirmed', 'cancelled', 'seated', 'no_show', 'declined', 'expired', 'completed']
// 'expired' is set by the system (cron), never picked by hand.
export const MANUAL_STATUSES = STATUSES.filter(s => s !== 'expired')
