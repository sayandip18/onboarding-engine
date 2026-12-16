import { useCallback, useEffect, useState } from 'react'
import { api } from './api.ts'

/** Loads an admin endpoint, then again every `ms` and whenever reload() is called. */
export function usePoll<T>(path: string, ms = 3000) {
  const [result, setResult] = useState<{ path: string; data: T } | null>(null)
  const [error, setError] = useState('')
  const [tick, setTick] = useState(0)

  useEffect(() => {
    let cancelled = false
    const load = () =>
      api<T>(path).then(
        (data) => { if (!cancelled) { setResult({ path, data }); setError('') } },
        (e: Error) => { if (!cancelled) setError(e.message) },
      )
    void load()
    const t = setInterval(() => void load(), ms)
    return () => { cancelled = true; clearInterval(t) }
  }, [path, ms, tick])

  return {
    /** Null while a different path is loading, so one student's data never shows under another. */
    data: result?.path === path ? result.data : null,
    /** The last data for any path: keeps a table on screen while its filter changes. */
    latest: result?.data ?? null,
    error,
    reload: useCallback(() => setTick((t) => t + 1), []),
  }
}

/** Runs admin actions one at a time and keeps the outcome for display. */
export function useAction(onDone?: () => void) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)

  const run = async (fn: () => Promise<unknown>, done: string | ((result: unknown) => string)): Promise<boolean> => {
    setBusy(true)
    setMessage(null)
    try {
      const r = await fn()
      setMessage({ ok: true, text: typeof done === 'string' ? done : done(r) })
      return true
    } catch (e) {
      setMessage({ ok: false, text: (e as Error).message })
      return false
    } finally {
      setBusy(false)
      onDone?.()
    }
  }
  return { busy, message, run }
}

/** The part of the URL after #, e.g. "student/12". */
export function useHash(): string {
  const read = () => window.location.hash.slice(1)
  const [hash, setHash] = useState(read)
  useEffect(() => {
    const on = () => setHash(read())
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  return hash
}
