import { useEffect, useState } from 'react'
import { publicApi, PublicApiError } from './api.ts'
import Intake, { type AnswerValue, type IntakeView } from './Intake.tsx'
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
          <p>Hi {app.studentFirstName}, welcome to Alcovia.</p>
          <StudentIntake key={app.deviceToken} deviceToken={app.deviceToken} />
        </>
      )}
      {error && <p className="err" role="alert">{error.message}</p>}
      {app && <p><button className="btn ghost" onClick={() => save(null)}>Uninstall</button></p>}
    </Shell>
  )
}

type Result = IntakeView & { removedAnswers: number }

function StudentIntake({ deviceToken }: { deviceToken: string }) {
  const [view, setView] = useState<Result | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let cancelled = false
    publicApi<Result>('/app/intake', { bearer: deviceToken }).then(
      (v) => { if (!cancelled) { setView(v); setError('') } },
      (e: PublicApiError) => { if (!cancelled) setError(e.message) },
    )
    return () => { cancelled = true }
  }, [deviceToken, attempt])

  const answer = async (questionId: string, value: AnswerValue) => {
    setBusy(true)
    setError('')
    try {
      setView(await publicApi<Result>('/app/intake/answers', { method: 'POST', bearer: deviceToken, body: { questionId, value } }))
      return true
    } catch (e) {
      setError((e as PublicApiError).message)
      return false
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      {error && <p className="err" role="alert">{error}</p>}
      {!view && (error ? <button className="btn" onClick={() => setAttempt((a) => a + 1)}>Try again</button> : <p className="muted">Loading...</p>)}
      {view && view.removedAnswers > 0 && <p className="muted" role="status">We cleared some later answers that no longer apply.</p>}
      {view && !view.question && <StudyLog deviceToken={deviceToken} />}
      {view && <Intake view={view} busy={busy} onAnswer={answer} />}
    </>
  )
}

/** Daily study log. Polls because the admin can move the virtual clock to another day while this page is open. */
function StudyLog({ deviceToken }: { deviceToken: string }) {
  const [logged, setLogged] = useState<boolean | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    const load = () =>
      publicApi<{ loggedToday: boolean }>('/app/study-log', { bearer: deviceToken }).then(
        (r) => { if (!cancelled) { setLogged(r.loggedToday); setError('') } },
        (e: PublicApiError) => { if (!cancelled) setError(e.message) },
      )
    void load()
    const t = setInterval(() => void load(), 5000)
    return () => { cancelled = true; clearInterval(t) }
  }, [deviceToken])

  const log = () =>
    publicApi<{ loggedToday: boolean }>('/app/study-log', { method: 'POST', bearer: deviceToken }).then(
      (r) => { setLogged(r.loggedToday); setError('') },
      (e: PublicApiError) => setError(e.message),
    )

  return (
    <section className="content-block">
      <b>Today's study</b>
      {logged === true && <p role="status">Logged for today. Well done!</p>}
      {logged === false && <p><button className="btn" onClick={() => void log()}>Log study</button></p>}
      {error && <p className="err" role="alert">{error}</p>}
    </section>
  )
}
