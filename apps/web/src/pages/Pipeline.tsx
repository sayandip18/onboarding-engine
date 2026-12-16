import { useState } from 'react'
import { api } from '../api.ts'
import { useAction, usePoll } from '../hooks.ts'
import { duration, stageLabel, STAGES } from '../labels.ts'
import StartButtons from '../StartButtons.tsx'
import { ist } from '../time.ts'

export interface PipelineRow {
  id: number
  name: string
  cro_name: string
  current_stage: string | null
  stage_entered_at: string | null
  paused: boolean
  trigger_source: string | null
  seconds_in_stage: number | null
  stuck: boolean
  open_items: number
}
interface Page {
  items: PipelineRow[]
  total: number
  counts: { stage: string; n: number }[]
}

const PAGE_SIZE = 25

/** Every student, where they are, and who needs a look. */
export default function Pipeline() {
  const [stage, setStage] = useState('')
  const [stuck, setStuck] = useState(false)
  const [q, setQ] = useState('')
  const [offset, setOffset] = useState(0)
  const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset), stuck: String(stuck) })
  if (stage) params.set('stage', stage)
  if (q.trim()) params.set('q', q.trim())
  const { latest: page, error, reload } = usePoll<Page>(`/admin/students?${params}`)
  const action = useAction(reload)

  const filter = (fn: () => void) => { fn(); setOffset(0) }
  const count = (s: string) => page?.counts.find((c) => c.stage === s)?.n ?? 0
  const all = page?.counts.reduce((sum, c) => sum + c.n, 0) ?? 0
  const reset = () => {
    if (window.confirm('Reset the demo?\n\nThis deletes every student, message, config change and question version, and goes back to the seed data.')) {
      void action.run(() => api('/admin/demo/reset', { method: 'POST' }), 'Demo reset. Three students, real time.')
    }
  }

  return (
    <div className="card">
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'start' }}>
        <h2>Pipeline</h2>
        <button className="btn ghost" disabled={action.busy} onClick={reset}>{action.busy ? 'Resetting...' : 'Reset demo'}</button>
      </div>
      <div className="row" style={{ marginBottom: 10 }}>
        <label>Stage
          <select value={stage} onChange={(e) => filter(() => setStage(e.target.value))}>
            <option value="">All ({all})</option>
            {STAGES.map(([id, label]) => <option key={id} value={id}>{label} ({count(id)})</option>)}
          </select>
        </label>
        <label>Name or id<input value={q} onChange={(e) => filter(() => setQ(e.target.value))} /></label>
        <label className="check"><input type="checkbox" checked={stuck} onChange={(e) => filter(() => setStuck(e.target.checked))} />Stuck only</label>
      </div>
      {error && <div className="err" role="alert">{error}</div>}
      {action.message && <div className={action.message.ok ? 'muted' : 'err'} role="status">{action.message.text}</div>}
      <table>
        <thead><tr><th>Student</th><th>Stage</th><th>Time in stage</th><th>Since (virtual IST)</th><th>CRO</th><th>Source</th><th /></tr></thead>
        <tbody>
          {page?.items.map((s) => (
            <tr key={s.id}>
              <td><a href={`#student/${s.id}`}>{s.name}</a> <span className="muted">#{s.id}</span></td>
              <td>
                <span className={`badge ${s.current_stage ?? ''}`}>{stageLabel(s.current_stage)}</span>
                {s.stuck && <span className="badge high">Stuck</span>}
                {s.paused && <span className="badge sending">Paused</span>}
              </td>
              <td>{duration(s.seconds_in_stage)}</td>
              <td>{ist(s.stage_entered_at)}</td>
              <td>{s.cro_name}</td>
              <td>{s.trigger_source === 'razorpay' ? 'Payment' : s.trigger_source === 'trial' ? 'Trial' : '-'}</td>
              <td>
                {s.current_stage === null && <StartButtons studentId={s.id} onDone={reload} />}
                {s.open_items > 0 && <a href="#attention">{s.open_items} need{s.open_items === 1 ? 's' : ''} attention</a>}
              </td>
            </tr>
          ))}
          {page?.items.length === 0 && <tr><td colSpan={7} className="muted">No students match.</td></tr>}
        </tbody>
      </table>
      {page && page.total > PAGE_SIZE && (
        <div className="row" style={{ marginTop: 10, alignItems: 'center' }}>
          <button className="btn ghost" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>Previous</button>
          <span className="muted">{offset + 1}-{Math.min(offset + PAGE_SIZE, page.total)} of {page.total}</span>
          <button className="btn ghost" disabled={offset + PAGE_SIZE >= page.total} onClick={() => setOffset(offset + PAGE_SIZE)}>Next</button>
        </div>
      )}
    </div>
  )
}
