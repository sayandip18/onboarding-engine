import { useEffect, useState } from 'react'
import { api } from '../api.ts'
import { ist } from '../time.ts'

interface Rule {
  id: number
  channel: string | null
  student_id: number | null
  recipient: string | null
  mode: string
  remaining: number | null
  active: boolean
  created_at: string
}

const MODES = [
  ['transient_error', 'Transient error (timeout / 5xx, retried)'],
  ['invalid_number', 'Invalid number (permanent, falls back)'],
  ['bounce', 'Hard bounce (permanent)'],
  ['no_receipt', 'Accepted but never delivered'],
  ['delivery_failed', 'Accepted, then delivery fails'],
]

/** Controls the mock providers' failures, and sends a test message through the real delivery engine. */
export default function FailureInjection() {
  const [rules, setRules] = useState<Rule[]>([])
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const [mode, setMode] = useState('invalid_number')
  const [channel, setChannel] = useState('')
  const [studentId, setStudentId] = useState('1')
  const [remaining, setRemaining] = useState('')
  const [onlyRecipient, setOnlyRecipient] = useState('')
  const [recipient, setRecipient] = useState('parent')

  const [tick, setTick] = useState(0)

  useEffect(() => {
    let cancelled = false
    api<{ items: Rule[] }>('/admin/failure-injection').then(
      (r) => { if (!cancelled) setRules(r.items) },
      (e: Error) => { if (!cancelled) setError(e.message) },
    )
    return () => { cancelled = true }
  }, [tick])

  const run = async (fn: () => Promise<unknown>, done: string) => {
    try {
      await fn()
      setError('')
      setInfo(done)
      setTick((t) => t + 1)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return (
    <>
      <div className="card">
        <h2>Add a failure rule</h2>
        <div className="row">
          <label>Failure<select value={mode} onChange={(e) => setMode(e.target.value)}>{MODES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <label>Channel<select value={channel} onChange={(e) => setChannel(e.target.value)}><option value="">all</option><option>whatsapp</option><option>sms</option><option>email</option></select></label>
          <label>Recipient<select value={onlyRecipient} onChange={(e) => setOnlyRecipient(e.target.value)}><option value="">all</option><option>parent</option><option>student</option><option>cro</option></select></label>
          <label>Student id (blank = all)<input value={studentId} onChange={(e) => setStudentId(e.target.value.replace(/\D/g, ''))} size={8} /></label>
          <label>Next N sends (blank = until removed)<input value={remaining} onChange={(e) => setRemaining(e.target.value.replace(/\D/g, ''))} size={8} /></label>
          <button className="btn" onClick={() => void run(() => api('/admin/failure-injection', { method: 'POST', body: { mode, channel: channel || null, studentId: studentId ? Number(studentId) : null, recipient: onlyRecipient || null, remaining: remaining ? Number(remaining) : null } }), 'Rule added')}>Add rule</button>
          <button className="btn ghost" onClick={() => void run(() => api('/admin/failure-injection/clear', { method: 'POST' }), 'All rules cleared')}>Clear all</button>
        </div>
      </div>

      <div className="card">
        <h2>Send a test message</h2>
        <div className="row">
          <label>Student id<input value={studentId} onChange={(e) => setStudentId(e.target.value.replace(/\D/g, ''))} size={8} /></label>
          <label>Recipient<select value={recipient} onChange={(e) => setRecipient(e.target.value)}><option>parent</option><option>student</option><option>cro</option></select></label>
          <button className="btn" disabled={!studentId} onClick={() => void run(() => api('/admin/notifications/test', { method: 'POST', body: { studentId: Number(studentId), recipient } }), 'Test message started: watch the Outbox')}>Send</button>
        </div>
        {info && <div className="muted" style={{ marginTop: 8 }}>{info}</div>}
        {error && <div className="err">{error}</div>}
      </div>

      <div className="card">
        <h2>Rules</h2>
        <table>
          <thead><tr><th>#</th><th>Failure</th><th>Channel</th><th>Student</th><th>Recipient</th><th>Remaining</th><th>State</th><th>Created</th><th /></tr></thead>
          <tbody>
            {rules.map((r) => (
              <tr key={r.id}>
                <td>{r.id}</td><td>{r.mode}</td><td>{r.channel ?? 'all'}</td><td>{r.student_id ?? 'all'}</td><td>{r.recipient ?? 'all'}</td><td>{r.remaining ?? 'until removed'}</td>
                <td><span className={`badge ${r.active ? 'sending' : ''}`}>{r.active ? 'active' : 'off'}</span></td>
                <td>{ist(r.created_at)}</td>
                <td>{r.active && <button className="btn ghost" onClick={() => void run(() => api(`/admin/failure-injection/${r.id}`, { method: 'DELETE' }), 'Rule removed')}>Remove</button>}</td>
              </tr>
            ))}
            {rules.length === 0 && <tr><td colSpan={9} className="muted">No rules. Providers succeed.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  )
}
