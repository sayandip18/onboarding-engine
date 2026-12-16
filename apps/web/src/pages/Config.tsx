import { useEffect, useState } from 'react'
import { api, ApiError } from '../api.ts'
import { stageLabel } from '../labels.ts'
import { ist } from '../time.ts'

type Json = Record<string, unknown>
interface Version {
  version: number
  config: Json
  created_at: string
  created_by: string
}
interface Cro {
  id: number
  name: string
  is_lead: boolean
}
type Kind = 'number' | 'time' | 'bool' | 'cro' | 'order'
type Field = [path: string, label: string, kind: Kind]

const SECTIONS: [string, Field[]][] = [
  ['Reminders', [
    ['reminderIntervalMinutes', 'Minutes between reminders', 'number'],
    ['quietStart', 'Messages allowed from (IST)', 'time'],
    ['quietEnd', 'Messages allowed until (IST)', 'time'],
  ]],
  ['Escalation', [
    ['escalation.croActionAtReminder', 'CRO is asked to call from reminder', 'number'],
    ['escalation.highSeverityAtReminder', 'Reminder limit: escalate at', 'number'],
    ['escalation.escalationContactCroId', 'Escalate to', 'cro'],
    ['escalation.postEscalationIntervalHours', 'Hours between reminders after that', 'number'],
    ['escalation.postEscalationDays', 'Days until stalled', 'number'],
  ]],
  ['Delivery', [
    ['phoneChannelOrder', 'Phone channel order', 'order'],
    ['linkExpiryHours', 'Links expire after (hours)', 'number'],
    ['deliveryWindowMinutes', 'Flag if not delivered in (minutes)', 'number'],
  ]],
  ['Stuck after (minutes in stage)', ['awaiting_form', 'awaiting_install', 'awaiting_first_login', 'adaptive_intake'].map(
    (s): Field => [`stuckThresholdMinutes.${s}`, stageLabel(s), 'number'])],
  ['Daily study log', [
    ['dailyLog.enabled', 'Check daily logs', 'bool'],
    ['dailyLog.studentNudgeTime', 'Nudge the student at (IST)', 'time'],
    ['dailyLog.parentNudgeTime', 'Tell the parent at (IST)', 'time'],
    ['dailyLog.croEscalationAfterMissedDays', 'Tell the CRO after missed days', 'number'],
  ]],
]
const FIELDS = SECTIONS.flatMap(([, fields]) => fields)
const ORDERS: [string, string[]][] = [
  ['WhatsApp, then SMS', ['whatsapp', 'sms']], ['SMS, then WhatsApp', ['sms', 'whatsapp']], ['WhatsApp only', ['whatsapp']], ['SMS only', ['sms']],
]

const get = (c: Json, path: string) => path.split('.').reduce<unknown>((v, k) => (v as Json | undefined)?.[k], c)
function set(c: Json, path: string, value: unknown): Json {
  const [head, ...rest] = path.split('.') as [string, ...string[]]
  return { ...c, [head]: rest.length ? set((c[head] as Json | undefined) ?? {}, rest.join('.'), value) : value }
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const show = (v: unknown) => (v === null || v === undefined ? 'none' : Array.isArray(v) ? v.join(' > ') : String(v))

/** What changed from the version before, in words. */
function changes(now: Json, before: Json | undefined): string {
  if (!before) return 'First version'
  const diffs = FIELDS.filter(([p]) => !same(get(now, p), get(before, p)))
  return diffs.map(([p, label]) => `${label}: ${show(get(before, p))} → ${show(get(now, p))}`).join('; ') || 'No changes'
}

export default function Config() {
  const [versions, setVersions] = useState<Version[]>([])
  const [cros, setCros] = useState<Cro[]>([])
  const [draft, setDraft] = useState<Json | null>(null)
  const [issues, setIssues] = useState<{ path: string; message: string }[]>([])
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const load = async () => {
    const [v, c] = await Promise.all([api<{ items: Version[] }>('/admin/config'), api<{ items: Cro[] }>('/admin/cros')])
    setVersions(v.items)
    setCros(c.items)
    setDraft(v.items[0]?.config ?? null)
    setIssues([])
  }
  useEffect(() => {
    // Once on entry: polling would overwrite edits.
    load().catch((e: Error) => setMessage({ ok: false, text: e.message }))
  }, [])

  const live = versions[0]
  if (!draft || !live) return <div className="card">{message ? <span className="err" role="alert">{message.text}</span> : 'Loading...'}</div>

  const save = async () => {
    setBusy(true)
    setMessage(null)
    try {
      const { version } = await api<{ version: number }>('/admin/config', { method: 'POST', body: { config: draft, baseVersion: live.version } })
      await load()
      setMessage({ ok: true, text: `Saved as v${version}. Each student picks it up at their next step; a reminder already scheduled keeps its time.` })
    } catch (e) {
      setMessage({ ok: false, text: (e as Error).message })
      setIssues((e instanceof ApiError && (e.data as { issues?: typeof issues } | null)?.issues) || [])
    } finally {
      setBusy(false)
    }
  }
  const change = (path: string, value: unknown) => { setDraft(set(draft, path, value)); setMessage(null) }

  const input = ([path, , kind]: Field) => {
    const value = get(draft, path)
    switch (kind) {
      case 'number':
        return <input type="number" min={0} value={value === null || value === undefined ? '' : String(value)} onChange={(e) => change(path, e.target.value === '' ? null : Number(e.target.value))} />
      case 'time':
        return <input type="time" value={String(value)} onChange={(e) => change(path, e.target.value)} />
      case 'bool':
        return <select value={String(value)} onChange={(e) => change(path, e.target.value === 'true')}><option value="true">On</option><option value="false">Off</option></select>
      case 'cro':
        return (
          <select value={value === null ? '' : String(value)} onChange={(e) => change(path, e.target.value ? Number(e.target.value) : null)}>
            <option value="">The CRO lead</option>
            {cros.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        )
      case 'order':
        return (
          <select value={ORDERS.findIndex(([, o]) => same(o, value))} onChange={(e) => change(path, ORDERS[Number(e.target.value)]![1])}>
            {ORDERS.map(([label], i) => <option key={label} value={i}>{label}</option>)}
          </select>
        )
    }
  }

  return (
    <>
      <div className="card">
        <h2>Settings <span className="muted">(v{live.version} is live)</span></h2>
        {SECTIONS.map(([title, fields]) => (
          <fieldset key={title} className="section">
            <legend>{title}</legend>
            {fields.map((f) => {
              const issue = issues.find((i) => i.path === f[0])
              return (
                <label key={f[0]}>{f[1]}{input(f)}
                  {issue && <span className="err" role="alert">{issue.message}</span>}
                </label>
              )
            })}
          </fieldset>
        ))}
        {issues.filter((i) => !FIELDS.some(([p]) => p === i.path)).map((i) => <div key={i.path} className="err" role="alert">{i.path}: {i.message}</div>)}
        {message && <div className={message.ok ? 'muted' : 'err'} role="status">{message.text}</div>}
        <div className="row" style={{ marginTop: 10 }}>
          <button className="btn" disabled={busy || same(draft, live.config)} onClick={() => void save()}>Save settings</button>
          <button className="btn ghost" disabled={busy || same(draft, live.config)} onClick={() => { setDraft(live.config); setIssues([]); setMessage(null) }}>Discard changes</button>
        </div>
      </div>
      <div className="card">
        <h2>History</h2>
        <table>
          <thead><tr><th>Version</th><th>Saved (real time)</th><th>By</th><th>Changed</th><th /></tr></thead>
          <tbody>
            {versions.map((v, i) => (
              <tr key={v.version}>
                <td>v{v.version}</td><td>{ist(v.created_at)}</td><td>{v.created_by}</td>
                <td>{v.version > 1 && !versions[i + 1] ? '' : changes(v.config, versions[i + 1]?.config)}</td>
                <td>{i > 0 && <button className="btn ghost" onClick={() => { setDraft(v.config); setIssues([]); setMessage({ ok: true, text: `Loaded v${v.version}. Save to make it live again.` }); window.scrollTo(0, 0) }}>Load</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}
