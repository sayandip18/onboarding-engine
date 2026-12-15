import { useEffect, useState } from 'react'
import { api } from './api.ts'
import { ist } from './time.ts'

interface Clock {
  offsetMs: number
  realNow: string
  virtualNow: string
  virtualIst: string
  warpEnabled: boolean
}

/** Virtual clock (DESIGN s4.3): shows virtual IST time and lets an admin fast-forward every workflow. */
export default function ClockControl() {
  const [clock, setClock] = useState<Clock | null>(null)
  const [hours, setHours] = useState('1')
  const [time, setTime] = useState('08:00')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    let cancelled = false
    const load = () =>
      api<Clock>('/admin/clock').then(
        (c) => { if (!cancelled) { setClock(c); setError('') } },
        (e: Error) => { if (!cancelled) setError(e.message) },
      )
    void load()
    const t = setInterval(() => void load(), 4000)
    return () => { cancelled = true; clearInterval(t) }
  }, [tick])

  const act = async (path: string, body?: unknown) => {
    setBusy(true)
    try {
      setClock(await api<Clock>(path, { method: 'POST', body }))
      setError('')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
      setTick((t) => t + 1)
    }
  }

  const warped = clock !== null && clock.offsetMs !== 0
  return (
    <div className="card clock" style={{ margin: 0, padding: '6px 10px' }}>
      <div className="row" style={{ alignItems: 'center', gap: 8 }}>
        <div>
          <div className="mono" style={{ fontSize: 14 }}>
            {clock ? `${clock.virtualIst} IST` : '...'} {warped && <span className="badge sending">virtual</span>}
          </div>
          <div className="muted" style={{ fontSize: 11 }} title={clock ? `real: ${ist(clock.realNow)}` : ''}>
            {warped ? `+${(clock!.offsetMs / 3_600_000).toFixed(2)}h from real time` : 'real time'}
          </div>
        </div>
        {clock?.warpEnabled && (
          <>
            {[1, 4, 12].map((h) => (
              <button key={h} className="btn ghost" disabled={busy} onClick={() => void act('/admin/clock/advance', { hours: h })}>+{h}h</button>
            ))}
            <input value={hours} onChange={(e) => setHours(e.target.value.replace(/[^\d.]/g, ''))} size={3} title="hours" />
            <button className="btn ghost" disabled={busy || !Number(hours)} onClick={() => void act('/admin/clock/advance', { hours: Number(hours) })}>Advance h</button>
            <input type="time" value={time} onChange={(e) => setTime(e.target.value)} title="set time (IST)" />
            <button className="btn ghost" disabled={busy || !time} onClick={() => void act('/admin/clock/set', { time })}>Set IST time</button>
            <button className="btn ghost" disabled={busy || !warped} onClick={() => void act('/admin/clock/reset')}>Reset</button>
          </>
        )}
        {error && <span className="err">{error}</span>}
      </div>
    </div>
  )
}
