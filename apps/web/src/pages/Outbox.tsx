import { Fragment, useEffect, useState } from 'react'
import { api } from '../api.ts'
import { ist } from '../time.ts'

interface Attempt {
  attemptNo: number
  channel: string
  errorClass: string | null
  providerMessageId: string | null
  response: Record<string, unknown> | null
  at: string
}
interface Notification {
  id: number
  idempotency_key: string
  student_id: number
  student_name: string
  recipient: string
  channel: string
  template: string
  status: string
  config_version: number | null
  rendered: { to?: string; subject?: string; body?: string } | null
  /** Mock providers only: the message as received, with working links. */
  mock_inbox_body: string | null
  created_at: string
  sent_at: string | null
  virtual_sent_at: string | null
  attempts: Attempt[]
}

/** Makes http(s) links in a message clickable. */
function Linked({ text }: { text: string }) {
  return <>{text.split(/(https?:\/\/\S+)/).map((part, i) => (i % 2 ? <a key={i} href={part} target="_blank" rel="noreferrer">{part}</a> : part))}</>
}

const STATUSES = ['', 'queued', 'sending', 'sent', 'delivered', 'failed', 'dead']
const CHANNELS = ['', 'whatsapp', 'sms', 'email']

/** Outbox: what was (or would have been) sent, on which channel, with every provider attempt. */
export default function Outbox({ forStudent }: { forStudent?: number }) {
  const [items, setItems] = useState<Notification[]>([])
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [channel, setChannel] = useState('')
  const [studentId, setStudentId] = useState(forStudent ? String(forStudent) : '')
  const [live, setLive] = useState(true)
  const [open, setOpen] = useState<number | null>(null)

  const [tick, setTick] = useState(0)

  useEffect(() => {
    const q = new URLSearchParams({ limit: '100' })
    if (status) q.set('status', status)
    if (channel) q.set('channel', channel)
    if (studentId) q.set('studentId', studentId)
    let cancelled = false
    const load = () =>
      api<{ items: Notification[] }>(`/admin/notifications?${q}`).then(
        (r) => { if (!cancelled) { setItems(r.items); setError('') } },
        (e: Error) => { if (!cancelled) setError(e.message) },
      )
    void load()
    if (!live) return () => { cancelled = true }
    const t = setInterval(() => void load(), 3000)
    return () => { cancelled = true; clearInterval(t) }
  }, [status, channel, studentId, live, tick])

  return (
    <div className="card">
      <h2>{forStudent ? 'Messages' : 'Outbox'}</h2>
      <div className="row" style={{ marginBottom: 10 }}>
        <label>Status<select value={status} onChange={(e) => setStatus(e.target.value)}>{STATUSES.map((s) => <option key={s} value={s}>{s || 'all'}</option>)}</select></label>
        <label>Channel<select value={channel} onChange={(e) => setChannel(e.target.value)}>{CHANNELS.map((s) => <option key={s} value={s}>{s || 'all'}</option>)}</select></label>
        {!forStudent && <label>Student id<input value={studentId} onChange={(e) => setStudentId(e.target.value.replace(/\D/g, ''))} size={6} /></label>}
        <label style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}><input type="checkbox" checked={live} onChange={(e) => setLive(e.target.checked)} />Live</label>
        <button className="btn ghost" onClick={() => setTick((t) => t + 1)}>Refresh</button>
      </div>
      {error && <div className="err">{error}</div>}
      <table>
        <thead><tr><th>#</th><th>Student</th><th>To</th><th>Channel</th><th>Template</th><th>Status</th><th>Attempts</th><th>Sent (virtual IST)</th></tr></thead>
        <tbody>
          {items.map((n) => (
            <Fragment key={n.id}>
              <tr className="clickable" onClick={() => setOpen(open === n.id ? null : n.id)}>
                <td>{n.id}</td>
                <td>{n.student_name} <span className="muted">#{n.student_id}</span></td>
                <td>{n.rendered?.to ?? <span className="muted">-</span>} <span className="muted">({n.recipient})</span></td>
                <td>{n.channel}</td>
                <td>{n.template}</td>
                <td><span className={`badge ${n.status}`}>{n.status}</span></td>
                <td>{n.attempts.length}</td>
                <td title={n.sent_at ? `real: ${ist(n.sent_at)}` : ''}>{ist(n.virtual_sent_at)}</td>
              </tr>
              {open === n.id && (
                <tr>
                  <td colSpan={8}>
                    <div className="mono muted">{n.idempotency_key} · config v{n.config_version ?? '-'}</div>
                    {n.rendered?.subject && <div><b>{n.rendered.subject}</b></div>}
                    {n.rendered?.body && <pre><Linked text={n.mock_inbox_body ?? n.rendered.body} /></pre>}
                    <table>
                      <thead><tr><th>Attempt</th><th>Channel</th><th>Result</th><th>Provider message</th><th>Detail</th><th>At (real time)</th></tr></thead>
                      <tbody>
                        {n.attempts.map((a) => (
                          <tr key={a.attemptNo}>
                            <td>{a.attemptNo}</td>
                            <td>{a.channel}</td>
                            <td><span className={`badge ${a.errorClass ? 'failed' : 'sent'}`}>{a.errorClass ?? 'accepted'}</span></td>
                            <td className="mono">{a.providerMessageId ?? '-'}</td>
                            <td className="mono">{a.response ? JSON.stringify(a.response) : ''}</td>
                            <td>{ist(a.at)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
          {items.length === 0 && <tr><td colSpan={8} className="muted">Nothing here yet.</td></tr>}
        </tbody>
      </table>
    </div>
  )
}
