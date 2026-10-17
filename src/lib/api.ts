export const API_BASE = import.meta.env.VITE_API_URL ?? ''
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}
export async function apiRequest<T>(
  path: string,
  token: string | null,
  init: RequestInit = {},
  signal?: AbortSignal,
): Promise<T> {
  const headers = new Headers(init.headers)
  headers.set('content-type', 'application/json')
  if (token) headers.set('Authorization', `Bearer ${token}`)
  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers,
    credentials: 'include',
    signal: signal ?? init.signal,
  })
  const result = await response.json()
  if (!response.ok)
    throw new ApiError(response.status, result.error ?? 'Request failed')
  return result
}
