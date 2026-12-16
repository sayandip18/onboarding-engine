import { useState, type FormEvent } from 'react'
import { api } from '../api.ts'
import { useAction, usePoll } from '../hooks.ts'
import { canResend, duration, reasonLabel, stageLabel } from '../labels.ts'
import StartButtons from '../StartButtons.tsx'
import { ist } from '../time.ts'
import Outbox from './Outbox.tsx'
import type { PipelineRow } from './Pipeline.tsx'

interface Contacts {
  studentPhone: string | null
  parentName: string | null
  parentPhone: string | null
  parentEmail: string | null
  preferredChannel: string | null
}
interface Detail {
  student: PipelineRow
  contacts: Contacts
  history: { stage: string; entered_at: string; source: string; reason: string | null }[]
  attention: { id: number; reason: string; severity: string; virtual_created_at: string }[]
  form: { school?: string; grade?: number; goals?: string } | null
  activity: { last_login: string | null; last_log: string | null }
  workflow: { reminders: number; nextAction: string | null; nextActionAt: string | null } | null
}

const NEXT: Record<string, string> = { initial: 'First message', reminder: 'Reminder', stall: 'Stop automatic messages' }

export default function Student({ id }: { id: number }) {
  const { data, error, reload } = usePoll<Detail>(`/admin/students/${id}`)
  const { busy, message, run } = useAction(reload)

  if (!data) return <div className="card">{error ? <span className="err" role="alert">{error}</span> : 'Loading...'}</div>
  const { student: s, workflow, form, activity } = data
  const act = (verb: string, done: string) => void run(() => api(`/admin/students/${id}/${verb}`, { method: 'POST' }), done)

  return (
    <>
      <div className="card">
        <a href="#pipeline">All students</a>
        <h1 className="name">{s.name} <span className="muted">#{s.id}</span></h1>
        <p>
          <span className={`badge ${s.current_stage ?? ''}`}>{stageLabel(s.current_stage)}</span>
          {s.stuck && <span className="badge high">Stuck</span>}
          {s.paused && <span className="badge sending">Paused</span>}
          {' '}{s.current_stage && `for ${duration(s.seconds_in_stage)}`} · CRO {s.cro_name}
        </p>
        {workflow?.nextAction && <p>Next: {NEXT[workflow.nextAction] ?? workflow.nextAction} at <b>{ist(workflow.nextActionAt)}</b> · reminders sent: {workflow.reminders}</p>}
        {form && <p className="muted">{form.school}, class {form.grade}{form.goals && ` · "${form.goals}"`}</p>}
        {activity.last_login && <p className="muted">Last login {ist(activity.last_login)} · last study log {ist(activity.last_log)}</p>}
        <div className="row" style={{ alignItems: 'center' }}>
          {s.current_stage !== null && (
            <>
              {s.paused
                ? <button className="btn" disabled={busy} onClick={() => act('resume', 'Resumed. Anything overdue goes out now, or at 08:00 if it is night.')}>Resume</button>
                : <button className="btn ghost" disabled={busy} onClick={() => act('pause', 'Paused. Nothing is sent until you resume.')}>Pause</button>}
              <button className="btn ghost" disabled={busy || !canResend(s.current_stage)} title={canResend(s.current_stage) ? 'Sends a fresh link and restarts the reminders. Older links stop working.' : 'Nothing to send in this stage'} onClick={() => act('resend', s.paused ? 'Will be sent when you resume.' : 'Sending this step again with a fresh link.')}>Resend step</button>
            </>
          )}
          <StartButtons studentId={id} started={s.current_stage !== null} onDone={reload} />
          {message && <span className={message.ok ? 'muted' : 'err'} role="status">{message.text}</span>}
        </div>
        {data.attention.length > 0 && (
          <ul>{data.attention.map((a) => <li key={a.id}><span className={`badge ${a.severity}`}>{a.severity}</span> <a href="#attention">{reasonLabel(a.reason)}</a> <span className="muted">{ist(a.virtual_created_at)}</span></li>)}</ul>
        )}
      </div>

      <ContactsForm key={id} id={id} contacts={data.contacts} onSaved={reload} />

      <div className="card">
        <h2>Stage history (virtual IST)</h2>
        <table>
          <tbody>
            {data.history.map((h, i) => <tr key={i}><td style={{ width: 190 }}>{ist(h.entered_at)}</td><td style={{ width: 190 }}>{stageLabel(h.stage)}</td><td className="muted">{h.reason}</td></tr>)}
            {data.history.length === 0 && <tr><td className="muted">Onboarding has not started.</td></tr>}
          </tbody>
        </table>
      </div>
      <Outbox key={`outbox-${id}`} forStudent={id} />
    </>
  )
}

/** Uncontrolled, so the page's polling never overwrites what is being typed. */
function ContactsForm({ id, contacts, onSaved }: { id: number; contacts: Contacts; onSaved: () => void }) {
  const { busy, message, run } = useAction(onSaved)
  const [initial] = useState(contacts)
  const save = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const body = Object.fromEntries(new FormData(e.currentTarget))
    void run(() => api(`/admin/students/${id}/contacts`, { method: 'POST', body }), 'Saved. New messages use these details.')
  }
  return (
    <form className="card" onSubmit={save}>
      <h2>Contacts</h2>
      <div className="row">
        <label>Parent name<input name="parentName" required defaultValue={initial.parentName ?? ''} /></label>
        <label>Parent phone<input name="parentPhone" type="tel" defaultValue={initial.parentPhone ?? ''} /></label>
        <label>Parent email<input name="parentEmail" type="email" defaultValue={initial.parentEmail ?? ''} size={26} /></label>
        <label>Try first
          <select name="preferredChannel" defaultValue={initial.preferredChannel ?? 'whatsapp'}><option value="whatsapp">WhatsApp</option><option value="sms">SMS</option><option value="email">No preference</option></select>
        </label>
        <label>Student phone<input name="studentPhone" type="tel" defaultValue={initial.studentPhone ?? ''} /></label>
        <button className="btn ghost" disabled={busy}>Save contacts</button>
      </div>
      {message && <div className={message.ok ? 'muted' : 'err'} role="status">{message.text}</div>}
    </form>
  )
}
