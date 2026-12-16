import { useEffect, useState, type ReactNode } from 'react'
import { getToken, setToken } from './api.ts'
import ClockControl from './ClockControl.tsx'
import { useHash } from './hooks.ts'
import Attention from './pages/Attention.tsx'
import Config from './pages/Config.tsx'
import FailureInjection from './pages/FailureInjection.tsx'
import Outbox from './pages/Outbox.tsx'
import Pipeline from './pages/Pipeline.tsx'
import Questions from './pages/Questions.tsx'
import Student from './pages/Student.tsx'

type ApiState = 'loading' | 'ok' | 'error'

const TABS: [string, string, ReactNode][] = [
  ['pipeline', 'Pipeline', <Pipeline />],
  ['attention', 'Needs attention', <Attention />],
  ['outbox', 'Outbox', <Outbox />],
  ['questions', 'Questions', <Questions />],
  ['config', 'Settings', <Config />],
  ['failures', 'Failure injection', <FailureInjection />],
]

function App() {
  const hash = useHash()
  const [api, setApi] = useState<ApiState>('loading')
  const [token, setTokenState] = useState(getToken())

  useEffect(() => {
    const controller = new AbortController()
    fetch('/api/health', { signal: controller.signal })
      .then((res) => setApi(res.ok ? 'ok' : 'error'))
      .catch((err: unknown) => {
        if (!(err instanceof DOMException && err.name === 'AbortError')) setApi('error')
      })
    return () => controller.abort()
  }, [])

  const studentId = /^student\/(\d+)$/.exec(hash)?.[1]
  const tab = studentId ? 'pipeline' : (TABS.find(([id]) => id === hash)?.[0] ?? 'pipeline')
  const page = studentId ? <Student key={studentId} id={Number(studentId)} /> : TABS.find(([id]) => id === tab)![2]

  return (
    <>
      <header className="top">
        <h1>Onboarding Engine</h1>
        <nav>
          {TABS.map(([id, label]) => <a key={id} href={`#${id}`} className={tab === id ? 'on' : ''} aria-current={tab === id ? 'page' : undefined}>{label}</a>)}
        </nav>
        <span className="spacer" />
        <span className="muted"><span className={`dot ${api === 'ok' ? 'ok' : api === 'error' ? 'bad' : ''}`} />API {api}</span>
        <label>Admin token
          <input type="password" value={token} placeholder="x-admin-token" onChange={(e) => { setTokenState(e.target.value); setToken(e.target.value) }} />
        </label>
      </header>
      <div style={{ padding: '10px 20px 0', maxWidth: 1200, margin: '0 auto' }}><ClockControl /></div>
      <main>{page}</main>
    </>
  )
}

export default App
