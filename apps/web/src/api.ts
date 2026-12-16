const KEY = 'onboarding-admin-token';

export const getToken = (): string => localStorage.getItem(KEY) ?? '';
export const setToken = (t: string): void => localStorage.setItem(KEY, t);

export class ApiError extends Error {
  status: number;
  /** The parsed error body. */
  data: unknown;
  constructor(status: number, message: string, data: unknown = null) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: init.method ?? 'GET',
    headers: { 'x-admin-token': getToken(), ...(init.body ? { 'content-type': 'application/json' } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  const text = await res.text();
  const data: unknown = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const msg = (data as { message?: unknown } | null)?.message;
    throw new ApiError(res.status, typeof msg === 'string' ? msg : JSON.stringify(msg ?? res.statusText), data);
  }
  return data as T;
}
