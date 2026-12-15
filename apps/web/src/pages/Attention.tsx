import { useEffect, useState } from 'react'
import { api } from '../api.ts'
import { ist } from '../time.ts'

interface Item {
  id: number
  student_id: number
  student_name: string
  reason: string
  severity: string
  detail: Record<string, unknown> | null
  created_at: string
}

/** Open attention items raised by failed sends. The full Needs attention page (resolve, retry) lands in Phase 7. */
export default function Attention() {
  const [items, setItems] = useState<Item[]>([])
  const [error, setError] = useState('')

  useEffect(() => {
    const load = () => api<{ items: Item[] }>('/admin/attention-items').then((r) => { setItems(r.items); setError('') }, (e: Error) => setError(e.message))
    void load()
    const t = setInterval(() => void load(), 3000)
    return () => clearInterval(t)
  }, [])

  return (
    <div className="card">
      <h2>Needs attention</h2>
      {error && <div className="err">{error}</div>}
      <table>
        <thead><tr><th>#</th><th>Student</th><th>Reason</th><th>Severity</th><th>Detail</th><th>Raised</th></tr></thead>
        <tbody>
          {items.map((i) => (
            <tr key={i.id}>
              <td>{i.id}</td>
              <td>{i.student_name} <span className="muted">#{i.student_id}</span></td>
              <td>{i.reason}</td>
              <td><span className={`badge ${i.severity}`}>{i.severity}</span></td>
              <td className="mono">{i.detail ? JSON.stringify(i.detail) : ''}</td>
              <td>{ist(i.created_at)}</td>
            </tr>
          ))}
          {items.length === 0 && <tr><td colSpan={6} className="muted">Nothing needs attention.</td></tr>}
        </tbody>
      </table>
    </div>
  )
}
