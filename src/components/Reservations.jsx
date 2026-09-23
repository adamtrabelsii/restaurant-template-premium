import { useState, useEffect } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { useLanguage } from '../i18n/LanguageContext'
import Reveal from './common/Reveal'
import FloatingPaths from './ui/floating-paths'
import { supabase } from '../lib/supabaseClient'
import { slotsFromServices, describeHours } from '../lib/schedule'
import { fetchPublicSchedule, fetchPublicSettings } from '../lib/scheduleData'
import { fetchAvailability, unavailableKind } from '../lib/availabilityData'

const FIELD = 'w-full bg-transparent border-b border-white/15 text-white font-montserrat text-sm py-3 outline-none placeholder:text-white/25 focus:border-ardor-gold transition-colors duration-200'
const STEPS = ['when', 'time', 'details']
const EASE = [0.16, 1, 0.3, 1]

// Local date (not UTC) so the min doesn't drift around midnight
const todayLocal = () => new Date().toLocaleDateString('en-CA')
const addDaysLocal = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA') }

export default function Reservations({ reducedMotion }) {
  const { t, lang } = useLanguage()
  const [step, setStep] = useState(0)
  const [submitted, setSubmitted] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const [data, setData] = useState({ date: '', time: '', guests: '', name: '', email: '', phone: '', notes: '', website: '' })

  const [times, setTimes] = useState(null)
  const [timesLoading, setTimesLoading] = useState(false)
  const [scheduleError, setScheduleError] = useState(false)
  const [slotInfo, setSlotInfo] = useState(null) // [{ slot, available, reason }] or null
  const [availLoading, setAvailLoading] = useState(false)
  const [availError, setAvailError] = useState(false)
  const [availNonce, setAvailNonce] = useState(0)
  const [slaHours, setSlaHours] = useState(24)
  const [maxParty, setMaxParty] = useState(10)
  const [horizonDays, setHorizonDays] = useState(60)
  const [openHours, setOpenHours] = useState('')
  const [scheduleNote, setScheduleNote] = useState(null)

  useEffect(() => {
    let cancelled = false
    fetchPublicSettings(supabase)
      .then(s => {
        if (cancelled) return
        setSlaHours(s.response_sla_hours)
        const max = Math.min(Number(s.max_party_size_online) || 10, 12)
        setMaxParty(max)
        setHorizonDays(Number(s.booking_horizon_days) || 60)
        setData(d => (d.guests && d.guests > max ? { ...d, guests: '' } : d))
      })
    return () => { cancelled = true }
  }, [])

  const update = (k, v) => {
    setData(d => ({ ...d, [k]: v }))
    if (error) setError(null)
  }

  useEffect(() => {
    if (!data.date) {
      setTimes(null)
      setOpenHours('')
      setScheduleNote(null)
      setScheduleError(false)
      setTimesLoading(false)
      return
    }
    let cancelled = false
    setTimesLoading(true)
    setScheduleError(false)
    fetchPublicSchedule(supabase, data.date)
      .then(({ services, note }) => {
        if (cancelled) return
        const slots = slotsFromServices(services)
        setTimes(slots)
        setOpenHours(describeHours(services))
        setScheduleNote(note)
        setData(d => ({ ...d, time: slots && slots.includes(d.time) ? d.time : '' }))
      })
      .catch(() => {
        if (cancelled) return
        setScheduleError(true)
        setTimes(null)
        setOpenHours('')
        setScheduleNote(null)
      })
      .finally(() => {
        if (!cancelled) setTimesLoading(false)
      })
    return () => { cancelled = true }
  }, [data.date])

  useEffect(() => {
    if (!data.date || !data.guests || !times || times.length === 0) {
      setSlotInfo(null)
      setAvailError(false)
      setAvailLoading(false)
      return
    }
    let cancelled = false
    setAvailLoading(true)
    setAvailError(false)
    fetchAvailability(supabase, data.date, Number(data.guests), times)
      .then(rows => {
        if (cancelled) return
        setSlotInfo(rows)
        setData(d => (rows.some(r => r.slot === d.time && r.available) ? d : { ...d, time: '' }))
      })
      .catch(() => {
        if (cancelled) return
        setAvailError(true)
        setSlotInfo(null)
      })
      .finally(() => {
        if (!cancelled) setAvailLoading(false)
      })
    return () => { cancelled = true }
  }, [data.date, data.guests, times, availNonce])

  const isClosed = data.date && !timesLoading && !scheduleError && times === null

  // Resets times/scheduleError/timesLoading (and stale availability)
  // synchronously, batched with the date change, so isClosed and the time
  // grid can't flash a stale state for one render before the effects commit —
  // see 17419e2. Don't remove as "redundant" with the effects' own resets.
  const setDate = (v) => {
    setData(d => ({ ...d, date: v }))
    setTimes(null)
    setOpenHours('')
    setScheduleNote(null)
    setScheduleError(false)
    setSlotInfo(null)
    if (v) setTimesLoading(true)
  }

  const pickGuests = (g) => {
    // Re-clicking the selected size changes no effect dependency, so the
    // availability effect wouldn't re-run to clear the reset below.
    if (g === data.guests) return
    update('guests', g)
    setSlotInfo(null)
    if (data.date) setAvailLoading(true)
  }

  const slotsPending = availLoading || (slotInfo === null && !availError)
  const selectedOk = Boolean(slotInfo && slotInfo.some(r => r.slot === data.time && r.available))

  const canNext = () => {
    if (step === 0) return Boolean(data.date && data.guests && !isClosed && !timesLoading && !scheduleError && times && times.length > 0)
    if (step === 1) return Boolean(data.time && selectedOk && !slotsPending)
    return Boolean(data.name && data.phone)
  }

  async function handleSubmit(e) {
    e.preventDefault()
    if (loading) return
    if (!canNext()) return
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/reservations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...data, locale: lang }),
      })
      const resBody = await res.json().catch(() => ({}))
      if (!res.ok || !resBody.ok) {
        if (resBody.error === 'unavailable') {
          // Someone took the seats between picking a time and submitting:
          // send the guest back to the time step with fresh availability.
          setError('unavailable')
          setStep(1)
          setSlotInfo(null)
          setAvailLoading(true)
          setAvailNonce(n => n + 1)
          setLoading(false)
          return
        }
        if (res.status === 429 || resBody.error === 'too_many') {
          setError('too_many')
          setLoading(false)
          return
        }
        setError(resBody.error === 'closed' ? 'closed' : resBody.error === 'invalid' ? 'invalid' : 'server')
        setLoading(false)
        return
      }
      setLoading(false)
      setSubmitted(true)
    } catch {
      setError('network')
      setLoading(false)
    }
  }

  return (
    <section id="reservations" className="relative bg-ardor-darker py-28 md:py-40 overflow-hidden noise">
      <FloatingPaths reducedMotion={reducedMotion} />
      <div className="absolute inset-0 pointer-events-none opacity-50" aria-hidden="true"
        style={{ background: 'radial-gradient(ellipse 60% 50% at 50% 30%, rgb(var(--red-rgb) / 0.10) 0%, transparent 65%), radial-gradient(ellipse 50% 50% at 50% 80%, rgb(var(--gold-rgb) / 0.06) 0%, transparent 70%)' }}
      />

      <div className="relative max-w-2xl mx-auto px-6">
        <Reveal reducedMotion={reducedMotion} className="text-center mb-12">
          <div className="flex items-center justify-center gap-3 mb-4">
            <span className="w-8 h-px bg-ardor-red/60" />
            <p className="font-montserrat text-[10px] tracking-[0.5em] uppercase text-ardor-red">{t('reservations.eyebrow')}</p>
            <span className="w-8 h-px bg-ardor-red/60" />
          </div>
          <h2 className="font-cormorant font-bold italic text-white" style={{ fontSize: 'clamp(2.5rem, 5vw, 4.5rem)', letterSpacing: '-0.02em' }}>
            {t('reservations.title')}
          </h2>
          <div className="w-20 h-px bg-gradient-to-r from-transparent via-ardor-gold to-transparent mx-auto mt-6" />
          <p className="font-montserrat text-white/60 text-sm mt-6">
            {t('reservations.blurb')}
          </p>
        </Reveal>

        <AnimatePresence mode="wait">
          {!submitted ? (
            <motion.div
              key="form"
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -20 }}
              transition={{ duration: 0.5, ease: EASE }}
              className="glass spotlight rounded-sm p-8 md:p-10"
            >
              {/* Progress dots */}
              <div className="flex items-center justify-center gap-4 mb-10">
                {STEPS.map((s, i) => (
                  <div key={s} className="flex items-center gap-4">
                    <button
                      type="button"
                      onClick={() => i <= step && setStep(i)}
                      className={`w-8 h-8 rounded-full flex items-center justify-center font-mono text-[11px] transition-all duration-300 ${
                        i === step ? 'bg-ardor-gold text-ardor-darker' :
                        i < step ? 'bg-ardor-gold/20 text-ardor-gold cursor-pointer' :
                        'border border-white/15 text-white/30'
                      }`}
                      aria-label={t('reservations.stepAria').replace('{n}', String(i + 1))}
                      aria-current={i === step ? 'step' : undefined}
                    >
                      {i + 1}
                    </button>
                    {i < STEPS.length - 1 && (
                      <div className="w-12 h-px bg-white/10 relative overflow-hidden">
                        <motion.div
                          className="absolute inset-0 bg-ardor-gold origin-left"
                          animate={{ scaleX: i < step ? 1 : 0 }}
                          transition={{ duration: 0.4, ease: EASE }}
                        />
                      </div>
                    )}
                  </div>
                ))}
              </div>

              <form onSubmit={handleSubmit} noValidate>
                {/* Honeypot — hidden from real visitors, catches simple bots */}
                <div style={{ position: 'absolute', left: '-9999px', opacity: 0, height: 0, overflow: 'hidden' }} aria-hidden="true">
                  <label htmlFor="res-website">{t('reservations.honeypotLabel')}</label>
                  <input
                    id="res-website"
                    name="website"
                    type="text"
                    tabIndex={-1}
                    autoComplete="off"
                    value={data.website}
                    onChange={e => update('website', e.target.value)}
                  />
                </div>

                <AnimatePresence mode="wait">
                  {step === 0 && (
                    <motion.div
                      key="step-when"
                      initial={{ opacity: 0, x: 20 }}
                      animate={{ opacity: 1, x: 0 }}
                      exit={{ opacity: 0, x: -20 }}
                      transition={{ duration: 0.35, ease: EASE }}
                      className="space-y-7"
                    >
                      <div>
                        <label htmlFor="res-date" className="block font-montserrat text-[10px] tracking-[0.4em] uppercase text-ardor-muted mb-3">{t('reservations.labels.date')}</label>
                        <input
                          id="res-date" type="date" required
                          value={data.date}
                          onChange={e => setDate(e.target.value)}
                          min={todayLocal()}
                          max={addDaysLocal(horizonDays)}
                          className={`${FIELD} [color-scheme:dark]`}
                        />
                        {isClosed && (
                          <div role="status" className="mt-3 space-y-1">
                            <p className="font-montserrat text-xs text-ardor-red">{t('reservations.closedDay')}</p>
                            {scheduleNote && <p className="font-montserrat text-xs text-ardor-gold/80">{scheduleNote}</p>}
                          </div>
                        )}
                        {!isClosed && openHours && (
                          <div role="status" className="mt-3 space-y-1">
                            <p className="font-montserrat text-xs text-ardor-gold/80">{t('reservations.openHours').replace('{hours}', openHours)}</p>
                            {scheduleNote && <p className="font-montserrat text-xs text-white/70">{scheduleNote}</p>}
                          </div>
                        )}
                        {scheduleError && (
                          <p role="alert" className="font-montserrat text-xs text-ardor-red mt-3">{t('reservations.scheduleError')}</p>
                        )}
                      </div>
                      <div>
                        <p id="res-guests-label" className="font-montserrat text-[10px] tracking-[0.4em] uppercase text-ardor-muted mb-3">{t('reservations.labels.guests')}</p>
                        <div className="grid grid-cols-4 gap-2" role="radiogroup" aria-labelledby="res-guests-label">
                          {Array.from({ length: maxParty }, (_, i) => i + 1).map(g => (
                            <button
                              key={g}
                              type="button"
                              role="radio"
                              aria-checked={data.guests === g}
                              onClick={() => pickGuests(g)}
                              className={`font-mono text-xl py-6 rounded-sm border transition-all duration-200 cursor-pointer tabular ${
                                data.guests === g
                                  ? 'border-ardor-gold text-ardor-gold bg-ardor-gold/5'
                                  : 'border-white/10 text-white/70 hover:border-white/30'
                              }`}
                            >
                              {g}
                            </button>
                          ))}
                        </div>
                        <p className="font-montserrat text-xs text-white/50 mt-3">{t('reservations.largerGroups')}</p>
                      </div>
                    </motion.div>
                  )}

                  {step === 1 && (
                    <motion.div
                      key="step-time"
                      initial={{ opacity: 0, x: 20 }}
                      animate={{ opacity: 1, x: 0 }}
                      exit={{ opacity: 0, x: -20 }}
                      transition={{ duration: 0.35, ease: EASE }}
                      className="space-y-4"
                    >
                      <p id="res-time-label" role="status" className="font-montserrat text-[10px] tracking-[0.4em] uppercase text-ardor-muted">
                        {slotsPending ? t('reservations.loadingTimes') : t('reservations.labels.time')}
                      </p>
                      {availError && (
                        <p role="alert" className="font-montserrat text-xs text-ardor-red">{t('reservations.scheduleError')}</p>
                      )}
                      {!availError && (
                        <div className="grid grid-cols-4 gap-2" role="radiogroup" aria-labelledby="res-time-label">
                          {(slotInfo || []).map(({ slot, available, reason }) => {
                            const kind = unavailableKind(reason)
                            return (
                              <button
                                key={slot}
                                type="button"
                                role="radio"
                                aria-checked={data.time === slot}
                                onClick={() => update('time', slot)}
                                disabled={!available || slotsPending}
                                className={`font-mono text-xs py-3 rounded-sm border transition-all duration-200 cursor-pointer tabular disabled:opacity-40 disabled:cursor-not-allowed ${
                                  data.time === slot
                                    ? 'border-ardor-gold text-ardor-gold bg-ardor-gold/5'
                                    : 'border-white/10 text-white/70 hover:border-white/30'
                                }`}
                              >
                                <span className={available ? '' : 'line-through'}>{slot}</span>
                                {!available && (
                                  <span className="block font-montserrat text-[9px] tracking-wide normal-case mt-1">
                                    {kind === 'full' ? t('reservations.fullyBooked') : t('reservations.slotUnavailable')}
                                  </span>
                                )}
                              </button>
                            )
                          })}
                        </div>
                      )}
                      {slotInfo && slotInfo.length > 0 && slotInfo.every(r => !r.available) && (
                        <p role="status" className="font-montserrat text-xs text-ardor-gold/80">{t('reservations.noTimesLeft')}</p>
                      )}
                    </motion.div>
                  )}

                  {step === 2 && (
                    <motion.div
                      key="step-details"
                      initial={{ opacity: 0, x: 20 }}
                      animate={{ opacity: 1, x: 0 }}
                      exit={{ opacity: 0, x: -20 }}
                      transition={{ duration: 0.35, ease: EASE }}
                      className="space-y-7"
                    >
                      <div>
                        <label htmlFor="res-name" className="block font-montserrat text-[10px] tracking-[0.4em] uppercase text-ardor-muted mb-3">{t('reservations.labels.name')}</label>
                        <input
                          id="res-name" type="text" required
                          value={data.name}
                          onChange={e => update('name', e.target.value)}
                          placeholder={t('reservations.placeholders.name')}
                          className={FIELD}
                        />
                      </div>
                      <div>
                        <label htmlFor="res-email" className="block font-montserrat text-[10px] tracking-[0.4em] uppercase text-ardor-muted mb-3">{t('reservations.labels.email')} <span className="normal-case tracking-normal text-white/30">({t('reservations.labels.optional')})</span></label>
                        <input
                          id="res-email" type="email"
                          value={data.email}
                          onChange={e => update('email', e.target.value)}
                          placeholder={t('reservations.placeholders.email')}
                          className={FIELD}
                        />
                      </div>
                      <div>
                        <label htmlFor="res-phone" className="block font-montserrat text-[10px] tracking-[0.4em] uppercase text-ardor-muted mb-3">{t('reservations.labels.phone')}</label>
                        <input
                          id="res-phone" type="tel" required
                          value={data.phone}
                          onChange={e => update('phone', e.target.value)}
                          placeholder={t('reservations.placeholders.phone')}
                          className={FIELD}
                        />
                      </div>
                      <div>
                        <label htmlFor="res-notes" className="block font-montserrat text-[10px] tracking-[0.4em] uppercase text-ardor-muted mb-3">{t('reservations.labels.notes')}</label>
                        <textarea
                          id="res-notes" rows={2}
                          value={data.notes}
                          onChange={e => update('notes', e.target.value)}
                          placeholder={t('reservations.placeholders.notes')}
                          className={`${FIELD} resize-none`}
                        />
                      </div>
                      <div className="pt-2 text-xs font-montserrat text-white/40 leading-relaxed">
                        {data.date} · {data.time} · {data.guests} {data.guests === 1 ? t('reservations.guestSingular') : t('reservations.guestPlural')}
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>

                {error && (
                  <p role="alert" className="font-montserrat text-xs text-ardor-red mt-6">
                    {t(`reservations.errors.${error}`)}
                  </p>
                )}

                {/* Nav buttons */}
                <div className="flex items-center justify-between mt-10 pt-6 border-t border-white/5">
                  <button
                    type="button"
                    onClick={() => { setStep(s => Math.max(0, s - 1)); setError(null) }}
                    disabled={step === 0}
                    className="font-montserrat text-[11px] tracking-[0.3em] uppercase text-ardor-muted disabled:opacity-30 hover:text-white transition-colors duration-200 cursor-pointer disabled:cursor-not-allowed"
                  >
                    {t('reservations.back')}
                  </button>

                  {step < STEPS.length - 1 ? (
                    <button
                      type="button"
                      onClick={() => { if (canNext()) { setStep(s => s + 1); setError(null) } }}
                      disabled={!canNext()}
                      className="relative font-montserrat text-[11px] tracking-[0.3em] uppercase text-white px-8 py-3 rounded-full overflow-hidden border border-white/15 group disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                    >
                      <span className="absolute inset-0" style={{ background: 'linear-gradient(135deg, var(--red), var(--gold))' }} />
                      <span className="relative">{t('reservations.next')}</span>
                    </button>
                  ) : (
                    <motion.button
                      type="submit"
                      disabled={loading || !canNext()}
                      className="relative font-montserrat text-[11px] tracking-[0.3em] uppercase text-ardor-darker px-10 py-3 rounded-full overflow-hidden disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                      whileHover={reducedMotion || loading ? {} : { scale: 1.02 }}
                      whileTap={reducedMotion || loading ? {} : { scale: 0.97 }}
                    >
                      <span className="absolute inset-0" style={{ background: 'var(--gold)' }} />
                      <span className="relative">{loading ? t('reservations.submitting') : t('reservations.submit')}</span>
                    </motion.button>
                  )}
                </div>
              </form>
            </motion.div>
          ) : (
            <motion.div
              key="success"
              role="status"
              aria-live="polite"
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.5, ease: EASE }}
              className="glass rounded-sm py-16 px-8 text-center"
            >
              <div className="w-16 h-16 rounded-full bg-ardor-gold/10 border border-ardor-gold/40 mx-auto mb-6 flex items-center justify-center">
                <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" className="text-ardor-gold" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M5 13l4 4L19 7" />
                </svg>
              </div>
              <p className="font-cormorant italic text-ardor-gold text-3xl mb-3">{t('reservations.successTitle')}</p>
              <p className="font-montserrat text-white/60 text-xs tracking-wide">{t('reservations.successBody').replace('{hours}', String(slaHours))}</p>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </section>
  )
}
