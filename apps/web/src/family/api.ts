export interface FieldError {
  field: string
  message: string
}

export class PublicApiError extends Error {
  status: number
  errors: FieldError[]
  constructor(status: number, message: string, errors: FieldError[] = []) {
    super(message)
    this.status = status
    this.errors = errors
  }
}

/** Calls the public API. Never sends the admin token. */
export async function publicApi<T>(path: string, init: { body?: unknown; method?: string; bearer?: string } = {}): Promise<T> {
  let res: Response
  try {
    res = await fetch(`/api${path}`, {
      method: init.method ?? 'GET',
      headers: {
        ...(init.body ? { 'content-type': 'application/json' } : {}),
        ...(init.bearer ? { authorization: `Bearer ${init.bearer}` } : {}),
      },
      body: init.body ? JSON.stringify(init.body) : undefined,
    })
  } catch {
    throw new PublicApiError(0, 'Could not connect. Check your internet and try again.')
  }
  const data = (await res.json().catch(() => null)) as { message?: unknown; errors?: FieldError[] } | null
  if (res.ok) return data as T
  if (res.status === 429) throw new PublicApiError(429, 'Too many attempts. Please wait a minute and try again.')
  if (res.status >= 500) throw new PublicApiError(res.status, 'Something went wrong on our side. Please try again.')
  throw new PublicApiError(res.status, typeof data?.message === 'string' ? data.message : 'Something went wrong.', data?.errors)
}
