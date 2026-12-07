// Nango over plain `fetch` — the proxy, a connection's credentials, and a
// direct Google call with a token we minted ourselves.
//
// Ported from the monorepo's `ingestion/nango/nangoAuth.ts`, which used the
// `@nangohq/node` SDK (Node only). The SDK's proxy is one HTTP call —
// `<host>/proxy/<endpoint>` with `Connection-Id`, `Provider-Config-Key`,
// `Retries` and `Retry-On` headers — so this is the same request without the
// dependency, and it runs in the default Convex runtime.
//
// Every call here is a READ on the provider side. Nothing creates, changes
// or deletes a Nango connection, and nothing triggers a Nango-side sync.

import { getNangoHost } from './secretKey'

export interface ProxyRequestParams {
  connectionId: string
  providerConfigKey: string
  endpoint: string
  params?: Record<string, any>
  secretKey: string
  /** Retries Nango performs server-side (>=500 / 429 / network by default). */
  retries?: number
  /**
   * Status codes Nango should retry, sent as its `Retry-On` header. Gmail
   * reports per-minute quota exhaustion as 403, not 429, so Gmail call sites
   * pass [403, 429, 500, 502, 503, 504]. Pass the FULL set you want.
   */
  retryOn?: number[]
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  data?: any
  headers?: Record<string, string>
}

/** An error from Nango or the provider behind it, with the HTTP status kept. */
export class NangoRequestError extends Error {
  status: number | undefined
  constructor(message: string, status?: number) {
    super(message)
    this.name = 'NangoRequestError'
    this.status = status
  }
}

/** Client-side attempts on top of Nango's own retries: connection resets only. */
const NETWORK_ATTEMPTS = 3

async function fetchWithNetworkRetry(
  url: string,
  init: RequestInit,
): Promise<Response> {
  let lastError: unknown
  for (let attempt = 0; attempt < NETWORK_ATTEMPTS; attempt++) {
    try {
      return await fetch(url, init)
    } catch (error) {
      lastError = error
      await new Promise((r) => setTimeout(r, 500 * 2 ** attempt))
    }
  }
  throw new NangoRequestError(
    `Network error calling ${new URL(url).origin}: ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`,
  )
}

function appendParams(url: URL, params?: Record<string, any>) {
  for (const [key, value] of Object.entries(params ?? {})) {
    if (value === undefined || value === null) continue
    // As the SDK did: one value per key (an array becomes "a,b").
    url.searchParams.set(key, String(value))
  }
}

/**
 * An authenticated request to the provider's API through Nango's proxy, so
 * the provider token never leaves Nango. Returns the parsed response body.
 */
export async function makeNangoProxyRequest({
  connectionId,
  providerConfigKey,
  endpoint,
  params,
  secretKey,
  // Safe as a default: ingestion is extract-only, so every proxy call is a
  // read and a retry happens entirely before any warehouse write.
  retries = 6,
  retryOn,
  method = 'GET',
  data,
  headers,
}: ProxyRequestParams): Promise<any> {
  const path = endpoint.startsWith('/') ? endpoint : `/${endpoint}`
  const url = new URL(`${getNangoHost()}/proxy${path}`)
  if (params) appendParams(url, params)

  // The SDK forwards caller headers to the provider as `Nango-Proxy-<name>`.
  const forwarded: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers ?? {})) {
    forwarded[`Nango-Proxy-${key}`] = value
  }
  const requestHeaders: Record<string, string> = {
    ...forwarded,
    Authorization: `Bearer ${secretKey}`,
    'Connection-Id': connectionId,
    'Provider-Config-Key': providerConfigKey,
    Retries: String(retries),
  }
  if (retryOn && retryOn.length > 0) {
    requestHeaders['Retry-On'] = retryOn.join(',')
  }
  const hasBody =
    (method === 'POST' || method === 'PUT' || method === 'PATCH') &&
    data !== undefined
  if (hasBody) requestHeaders['Content-Type'] = 'application/json'

  const response = await fetchWithNetworkRetry(url.toString(), {
    method,
    headers: requestHeaders,
    body: hasBody ? JSON.stringify(data) : undefined,
  })
  const text = await response.text()
  if (!response.ok) {
    throw new NangoRequestError(
      [
        `Nango proxy request failed: ${method} ${path}`,
        `status=${response.status}`,
        text ? `response=${text.slice(0, 2000)}` : null,
      ]
        .filter(Boolean)
        .join(' | '),
      response.status,
    )
  }
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

/** A direct provider call with a token we hold (domain-wide delegation). */
export async function makeDirectApiRequest({
  endpoint,
  params,
  accessToken,
  baseUrl = 'https://www.googleapis.com',
}: {
  endpoint: string
  params: Record<string, any>
  accessToken: string
  baseUrl?: string
}): Promise<any> {
  const url = new URL(endpoint, baseUrl)
  appendParams(url, params)
  const response = await fetch(url.toString(), {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
  })
  if (!response.ok) {
    const errorText = await response.text()
    throw new Error(`Direct API request failed: ${response.status} ${errorText}`)
  }
  return await response.json()
}

/**
 * A Nango connection with its credentials (the service-account key for a
 * `google-service-account` connection). Read-only.
 */
export async function getNangoConnection({
  connectionId,
  providerConfigKey,
  secretKey,
}: {
  connectionId: string
  providerConfigKey: string
  secretKey: string
}): Promise<any> {
  const url = new URL(
    `${getNangoHost()}/connections/${encodeURIComponent(connectionId)}`,
  )
  url.searchParams.set('provider_config_key', providerConfigKey)
  const response = await fetchWithNetworkRetry(url.toString(), {
    headers: {
      Authorization: `Bearer ${secretKey}`,
      'Content-Type': 'application/json',
    },
  })
  if (!response.ok) {
    const errorText = await response.text()
    throw new NangoRequestError(
      `Failed to get Nango connection: ${response.status} ${errorText.slice(0, 500)}`,
      response.status,
    )
  }
  return await response.json()
}
