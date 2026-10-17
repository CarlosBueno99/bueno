export class UpstreamError extends Error {
  constructor(
    public provider: string,
    public status: number,
  ) {
    super(`${provider} request failed (${status})`)
  }
}
export async function providerFetch(
  url: string | URL,
  init?: RequestInit,
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await fetcher(url, {
      ...init,
      signal: AbortSignal.timeout(15000),
      redirect: 'error',
    })
    if ((response.status === 429 || response.status >= 500) && attempt < 2) {
      const seconds = Number(response.headers.get('retry-after'))
      await response.body?.cancel()
      await new Promise((resolve) =>
        setTimeout(
          resolve,
          Math.min(
            Number.isFinite(seconds) && seconds > 0
              ? seconds * 1000
              : 250 * 2 ** attempt,
            5000,
          ),
        ),
      )
      continue
    }
    return response
  }
  throw new Error('Provider retry exhausted')
}
