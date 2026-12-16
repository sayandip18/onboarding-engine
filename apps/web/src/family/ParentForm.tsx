import { useEffect, useState, type FormEvent } from 'react'
import { publicApi, PublicApiError } from './api.ts'
import { LinkExpired, Shell } from './Shell.tsx'

interface FormInfo {
  studentFirstName: string
  submitted: boolean
}

/** Parent onboarding form at /f/{token}. The token is the only identifier involved. */
export default function ParentForm({ token }: { token: string }) {
  const path = `/public/forms/${encodeURIComponent(token)}`
  const [info, setInfo] = useState<FormInfo | null>(null)
  const [error, setError] = useState<PublicApiError | null>(null)
  const [busy, setBusy] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let cancelled = false
    publicApi<FormInfo>(path).then(
      (i) => { if (!cancelled) { setInfo(i); setError(null) } },
      (e: PublicApiError) => { if (!cancelled) setError(e) },
    )
    return () => { cancelled = true }
  }, [path, attempt])

  if (error?.status === 404) return <LinkExpired />
  if (!info) {
    return (
      <Shell>
        {error
          ? <><p className="err" role="alert">{error.message}</p><button className="btn" onClick={() => setAttempt((a) => a + 1)}>Try again</button></>
          : <p className="muted">Loading...</p>}
      </Shell>
    )
  }
  if (info.submitted) {
    return (
      <Shell>
        <h1>Thank you</h1>
        <p>We have received {info.studentFirstName}'s details. Next, we will send you a link to install the Alcovia app.</p>
      </Shell>
    )
  }

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const body = Object.fromEntries(new FormData(e.currentTarget))
    setBusy(true)
    setError(null)
    try {
      await publicApi(path, { method: 'POST', body })
      setInfo({ ...info, submitted: true })
    } catch (err) {
      setError(err as PublicApiError)
    } finally {
      setBusy(false)
    }
  }
  const fieldError = (name: string) => {
    const found = error?.errors.find((x) => x.field === name)
    return found && <span className="err" role="alert">{found.message}</span>
  }

  return (
    <Shell>
      <h1>Tell us about {info.studentFirstName}</h1>
      <p className="muted">This takes about a minute.</p>
      <form onSubmit={(e) => void submit(e)}>
        <label>School<input name="school" required minLength={2} maxLength={120} autoComplete="off" />{fieldError('school')}</label>
        <label>Class
          <select name="grade" required defaultValue="">
            <option value="" disabled>Choose a class</option>
            {Array.from({ length: 12 }, (_, i) => <option key={i + 1} value={i + 1}>Class {i + 1}</option>)}
          </select>{fieldError('grade')}
        </label>
        <label>{info.studentFirstName}'s mobile number (optional)
          <input name="studentPhone" type="tel" autoComplete="off" />
          <span>If you add it, we will send the app link there too.</span>{fieldError('studentPhone')}
        </label>
        <label>What would you like help with? (optional)<textarea name="goals" rows={3} maxLength={1000} />{fieldError('goals')}</label>
        {error && error.errors.length === 0 && <p className="err" role="alert">{error.message}</p>}
        <button className="btn" disabled={busy}>{busy ? 'Submitting...' : 'Submit'}</button>
      </form>
    </Shell>
  )
}
