import { useEffect, useState } from 'react'
import { getToken, setToken } from './api.ts'
import Attention from './pages/Attention.tsx'
import ClockControl from './ClockControl.tsx'
import FailureInjection from './pages/FailureInjection.tsx'
import Outbox from './pages/Outbox.tsx'
import Questions from './pages/Questions.tsx'

type Tab = 'outbox' | 'failures' | 'attention' | 'questions'
type ApiState = 'loading' | 'ok' | 'error'

const TABS: [Tab, string][] = [['outbox', 'Outbox'], ['failures', 'Failure injection'], ['attention', 'Needs attention'], ['questions', 'Questions']]

function App() {
  const [tab, setTab] = useState<Tab>('outbox')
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

  return (
    <>
      <header className="top">
        <h1>Onboarding Engine</h1>
        <nav>
          {TABS.map(([id, label]) => (
            <button key={id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>{label}</button>
          ))}
        </nav>
        <span className="spacer" />
        <span className="muted"><span className={`dot ${api === 'ok' ? 'ok' : api === 'error' ? 'bad' : ''}`} />API {api}</span>
        <label>Admin token
          <input type="password" value={token} placeholder="x-admin-token" onChange={(e) => { setTokenState(e.target.value); setToken(e.target.value) }} />
        </label>
      </header>
      <div style={{ padding: '10px 20px 0', maxWidth: 1200, margin: '0 auto' }}><ClockControl /></div>
      <main>
        {tab === 'outbox' && <Outbox />}
        {tab === 'failures' && <FailureInjection />}
        {tab === 'attention' && <Attention />}
        {tab === 'questions' && <Questions />}
      </main>
    </>
  )
}

export default App
