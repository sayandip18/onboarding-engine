import { useState } from 'react'
import { publicApi, PublicApiError } from './api.ts'
import { LinkExpired, Shell } from './Shell.tsx'

const STORE = 'fake-app'
const DEVICE = 'fake-app-device'

/** What the installed app remembers. `installToken` tells us which link it was installed from. */
interface Installed {
  installToken: string
  deviceToken: string
  studentFirstName: string
  loggedIn: boolean
}

const load = (): Installed | null => JSON.parse(localStorage.getItem(STORE) ?? 'null') as Installed | null

function deviceId(): string {
  const id = localStorage.getItem(DEVICE) ?? crypto.randomUUID()
  localStorage.setItem(DEVICE, id)
  return id
}

/**
 * Stand-in for the Android app (DESIGN s4.5). The tracked link lands here with an install token; the buttons make
 * the same calls the real app would make on first launch and on login.
 */
export default function FakeApp() {
  const linkToken = new URLSearchParams(window.location.hash.slice(1)).get('install')
  const [app, setApp] = useState<Installed | null>(() => {
    const saved = load()
    // Opening a different link (another student, or a resend) is a fresh install.
    return linkToken && saved?.installToken !== linkToken ? null : saved
  })
  const [error, setError] = useState<PublicApiError | null>(null)
  const [busy, setBusy] = useState(false)

  const save = (next: Installed | null) => {
    if (next) localStorage.setItem(STORE, JSON.stringify(next))
    else localStorage.removeItem(STORE)
    setApp(next)
  }
  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
    } catch (e) {
      setError(e as PublicApiError)
    } finally {
      setBusy(false)
    }
  }

  const install = (installToken: string) => run(async () => {
    const r = await publicApi<{ deviceToken: string; studentFirstName: string }>('/app/register', { method: 'POST', body: { installToken, deviceId: deviceId() } })
    save({ installToken, ...r, loggedIn: false })
  })
  const login = (current: Installed) => run(async () => {
    await publicApi('/app/login', { method: 'POST', bearer: current.deviceToken })
    save({ ...current, loggedIn: true })
  })

  if (error?.status === 404) return <LinkExpired />
  return (
    <Shell>
      <p className="muted">App simulator</p>
      {!app && linkToken && (
        <>
          <h1>Alcovia for Android</h1>
          <p>The download is ready. Installing opens the app for the first time.</p>
          <button className="btn" disabled={busy} onClick={() => void install(linkToken)}>{busy ? 'Installing...' : 'Install'}</button>
        </>
      )}
      {!app && !linkToken && (
        <>
          <h1>App not installed</h1>
          <p>Open the app link from a message in the admin Outbox to install it.</p>
        </>
      )}
      {app && !app.loggedIn && (
        <>
          <h1>Hi {app.studentFirstName}</h1>
          <p>The app is installed. Log in to get started.</p>
          <button className="btn" disabled={busy} onClick={() => void login(app)}>{busy ? 'Logging in...' : 'Log in'}</button>
        </>
      )}
      {app?.loggedIn && (
        <>
          <h1>Welcome, {app.studentFirstName}</h1>
          <p>You are logged in.</p>
        </>
      )}
      {error && <p className="err" role="alert">{error.message}</p>}
      {app && <p><button className="btn ghost" onClick={() => save(null)}>Uninstall</button></p>}
    </Shell>
  )
}
