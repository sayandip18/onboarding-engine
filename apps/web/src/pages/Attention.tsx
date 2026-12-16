import { useState } from 'react'
import { api } from '../api.ts'
import { useAction, usePoll } from '../hooks.ts'
import { reasonLabel, stageLabel } from '../labels.ts'
import { ist } from '../time.ts'

interface Item {
  id: number
  student_id: number
  student_name: string
  reason: string
  severity: string
  detail: Record<string, unknown> | null
  created_at: string
  virtual_created_at: string
  resolved_at: string | null
  action: 'retry' | 'resend' | null
}

const list = (v: unknown) => (Array.isArray(v) ? v.join(', ') : String(v ?? ''))

/** One readable line per kind of item. */
function describe({ reason, detail: d }: Item): string {
  if (!d) return ''
  switch (reason) {
    case 'invalid_number':
    case 'bounce':
    case 'all_channels_failed':
      return [
        d.kind && `"${list(d.kind)}" to ${list(d.recipient)}`,
        d.channelsTried && `tried ${list(d.channelsTried) || 'nothing: no contact details'}`,
        d.reachedViaOtherChannel ? 'they were reached another way' : 'nobody was reached',
      ].filter(Boolean).join(' · ')
    case 'delivery_timeout':
      return `"${list(d.template)}" by ${list(d.channel)} was accepted but never confirmed`
    case 'stuck':
      return `${stageLabel(list(d.stage))} since ${ist(list(d.since))}`
    case 'stage_drift':
      return `database: ${list(d.database)}, workflow: ${list(d.workflow)}`
    case 'missed_daily_log':
      return `${list(d.missedDays)} days missed · last log ${list(d.lastLog)} · last login ${list(d.lastLogin)}`
    case 'reminders_exhausted':
      return `waiting for ${list(d.waitingOn)} after ${list(d.reminders)} reminders`
    case 'stalled':
      return `waiting for ${list(d.waitingOn)}`
    default:
      return JSON.stringify(d)
  }
}

/** Everything a person should look at, worst first, with the action that usually fixes it. */
export default function Attention() {
  const [showResolved, setShowResolved] = useState(false)
  const { latest, error, reload } = usePoll<{ items: Item[] }>(`/admin/attention-items?open=${!showResolved}`)
  const { busy, message, run } = useAction(reload)

  const post = (path: string) => api(path, { method: 'POST' })
  const resolve = (i: Item) => void run(() => post(`/admin/attention-items/${i.id}/resolve`), 'Marked as resolved.')
  const retry = (i: Item) => void run(() => post(`/admin/attention-items/${i.id}/retry`), `Sending again to ${i.student_name}'s current contact details. If it fails, a new item appears here.`)
  const resend = (i: Item) => void run(async () => {
    await post(`/admin/students/${i.student_id}/resend`)
    await post(`/admin/attention-items/${i.id}/resolve`)
  }, `Sending ${i.student_name}'s current step again with a fresh link.`)

  return (
    <div className="card">
      <h2>Needs attention</h2>
      <label className="check"><input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} />Show resolved</label>
      {error && <div className="err" role="alert">{error}</div>}
      {message && <div className={message.ok ? 'muted' : 'err'} role="status">{message.text}</div>}
      <table>
        <thead><tr><th>Student</th><th>What happened</th><th>Severity</th><th>Raised (virtual IST)</th><th /></tr></thead>
        <tbody>
          {latest?.items.map((i) => (
            <tr key={i.id}>
              <td><a href={`#student/${i.student_id}`}>{i.student_name}</a> <span className="muted">#{i.student_id}</span></td>
              <td><b>{reasonLabel(i.reason)}</b><br /><span className="muted">{describe(i)}</span></td>
              <td><span className={`badge ${i.severity}`}>{i.severity}</span></td>
              <td title={`real: ${ist(i.created_at)}`}>{ist(i.virtual_created_at)}</td>
              <td>
                {i.resolved_at ? <span className="muted">Resolved</span> : (
                  <div className="row" style={{ flexWrap: 'nowrap' }}>
                    {i.action === 'retry' && <button className="btn" disabled={busy} onClick={() => retry(i)}>Retry</button>}
                    {i.action === 'resend' && <button className="btn" disabled={busy} onClick={() => resend(i)}>Resend step</button>}
                    <button className="btn ghost" disabled={busy} onClick={() => resolve(i)}>Resolve</button>
                  </div>
                )}
              </td>
            </tr>
          ))}
          {latest?.items.length === 0 && <tr><td colSpan={5} className="muted">Nothing needs attention.</td></tr>}
        </tbody>
      </table>
    </div>
  )
}
