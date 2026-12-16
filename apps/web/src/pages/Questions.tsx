import { useEffect, useState } from 'react'
import { api, ApiError } from '../api.ts'
import Intake, { type AnswerValue, type IntakeView } from '../family/Intake.tsx'
import { ist } from '../time.ts'

interface Version {
  version: number
  status: string
  published_at: string | null
  students: number
}
interface Issue {
  code: string
  message: string
}
interface Simulation {
  answers: { questionId: string; value: AnswerValue; tags?: string[] }[]
  removed: { questionId: string; reason: string }[]
  facts: string[]
  view: IntakeView
}

/** Edit, check, try out and publish the question tree. Publishing adds a version; nothing already live changes. */
export default function Questions() {
  const [versions, setVersions] = useState<Version[]>([])
  const [loaded, setLoaded] = useState<number | null>(null)
  const [text, setText] = useState('')
  const [issues, setIssues] = useState<Issue[]>([])
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const [busy, setBusy] = useState(false)
  /** The set is kept with its run, so typing in the editor does not change a simulation half way. */
  const [sim, setSim] = useState<{ set: unknown; run: Simulation } | null>(null)
  /** The live version this edit builds on; the server refuses to publish if it has moved. */
  const [base, setBase] = useState<number | null>(null)

  const run = async (fn: () => Promise<void>): Promise<boolean> => {
    setBusy(true)
    setError('')
    setInfo('')
    try {
      await fn()
      return true
    } catch (e) {
      setError((e as Error).message)
      if (e instanceof ApiError) setIssues((e.data as { issues?: Issue[] } | null)?.issues ?? [])
      return false
    } finally {
      setBusy(false)
    }
  }

  const open = async (version?: number) => {
    const { items } = await api<{ items: Version[] }>('/admin/question-sets')
    const live = items.find((v) => v.status === 'published')?.version ?? null
    const target = version ?? live
    setVersions(items)
    setBase(live)
    if (target === null) return
    const { set } = await api<{ set: unknown }>(`/admin/question-sets/${target}`)
    setLoaded(target)
    setText(JSON.stringify(set, null, 2))
    setIssues([])
    setSim(null)
  }

  useEffect(() => {
    // Loads once on entry; afterwards only when the admin asks, so edits are never overwritten.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void run(() => open())
  }, [])

  const parsed = (): unknown => {
    try {
      return JSON.parse(text)
    } catch (e) {
      setIssues([])
      throw new Error(`This is not valid JSON: ${(e as Error).message}`, { cause: e })
    }
  }

  const validate = () => run(async () => {
    const r = await api<{ issues: Issue[] }>('/admin/question-sets/validate', { method: 'POST', body: { set: parsed() } })
    setIssues(r.issues)
    if (!r.issues.length) setInfo('No problems found.')
  })
  /** Starts from the editor's text, or continues a run that already has its set. */
  const simulate = (current?: unknown, body: object = {}) => run(async () => {
    const set = current ?? parsed()
    const r = await api<Simulation>('/admin/question-sets/simulate', { method: 'POST', body: { set, ...body } })
    setIssues([])
    setSim({ set, run: r })
  })
  const publish = () => run(async () => {
    const { version } = await api<{ version: number }>('/admin/question-sets/publish', { method: 'POST', body: { set: parsed(), baseVersion: base } })
    await open(version)
    setInfo(`v${version} is live for students who have not started the questions yet.`)
  })

  return (
    <>
      <div className="card">
        <h2>Question tree</h2>
        <div className="row" style={{ marginBottom: 10 }}>
          <label>Version
            <select value={loaded ?? ''} disabled={busy} onChange={(e) => void run(() => open(Number(e.target.value)))}>
              {versions.map((v) => (
                <option key={v.version} value={v.version}>v{v.version} ({v.status === 'published' ? 'live' : v.status}, {v.students} students{v.published_at ? `, ${ist(v.published_at)}` : ''})</option>
              ))}
            </select>
          </label>
          <button className="btn ghost" disabled={busy || !text} onClick={() => void validate()}>Validate</button>
          <button className="btn ghost" disabled={busy || !text} onClick={() => void simulate()}>Simulate</button>
          <button className="btn" disabled={busy || base === null} onClick={() => void publish()}>Publish as new version</button>
        </div>
        {error && <div className="err" role="alert">{error}</div>}
        {info && <div className="muted" role="status">{info}</div>}
        {issues.length > 0 && <ul className="err">{issues.map((i, n) => <li key={n}>{i.message}</li>)}</ul>}
        <div className="editor">
          <textarea aria-label="Question set JSON" className="mono" spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} />
          {sim && (
            <div className="sim">
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <b>Simulation</b>
                <button className="btn ghost" disabled={busy} onClick={() => void simulate(sim.set)}>Start over</button>
              </div>
              <Intake view={sim.run.view} busy={busy} onAnswer={(questionId, value) => simulate(sim.set, { answers: sim.run.answers, step: { questionId, value } })} />
              <div className="mono muted">facts: {sim.run.facts.join(', ') || 'none'}</div>
              {sim.run.removed.map((r) => <div key={r.questionId} className="mono muted">removed {r.questionId}: {r.reason}</div>)}
            </div>
          )}
        </div>
      </div>
    </>
  )
}
