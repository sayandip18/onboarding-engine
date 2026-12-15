import { useEffect, useState } from 'react'
import './App.css'

type ApiState = 'loading' | 'ok' | 'error'

function App() {
  const [api, setApi] = useState<ApiState>('loading')

  useEffect(() => {
    const controller = new AbortController()
    fetch('/api/health', { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(res.statusText))))
      .then((body: { status: string }) => setApi(body.status === 'ok' ? 'ok' : 'error'))
      .catch((err: unknown) => {
        if (!(err instanceof DOMException && err.name === 'AbortError')) setApi('error')
      })
    return () => controller.abort()
  }, [])

  return (
    <section id="center">
      <h1>Onboarding Engine</h1>
      <p>API status: {api}</p>
    </section>
  )
}

export default App
