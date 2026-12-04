// HTTP helpers for the OAuth side of an org MCP, for an app whose sign-in is
// Better Auth with its `mcp` plugin on Convex. Plain functions over
// Request/Response; the app wraps each in an httpAction and routes it.
//
// Why these exist:
//
// - Better Auth's mcp plugin advertises its discovery document from the global
//   `baseURL` (the frontend origin), which does not serve /api/auth. The
//   document is served here instead, pointing at the origin that does.
// - The gateway appends a trailing slash to `resource`; Claude Code rejects a
//   `resource` that is not exactly the URL it connected to. `withExactResource`
//   strips it.
// - With the crossDomain plugin the session lives in the frontend's
//   localStorage, so a browser redirect to /api/auth/mcp/authorize carries no
//   session and loops back to the sign-in page. The sign-in page instead POSTs
//   the authorize query here with its session header, authorize runs
//   server-side, and the client's redirect URL comes back as JSON.

/** The RFC 8414 authorization-server document, for endpoints under `base`. */
export function authServerMetadataResponse(base: string): Response {
  const metadata = {
    issuer: base,
    authorization_endpoint: `${base}/api/auth/mcp/authorize`,
    token_endpoint: `${base}/api/auth/mcp/token`,
    userinfo_endpoint: `${base}/api/auth/mcp/userinfo`,
    jwks_uri: `${base}/api/auth/mcp/jwks`,
    registration_endpoint: `${base}/api/auth/mcp/register`,
    scopes_supported: ['openid', 'profile', 'email', 'offline_access'],
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    subject_types_supported: ['public'],
    id_token_signing_alg_values_supported: ['RS256', 'none'],
    token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post', 'none'],
    code_challenge_methods_supported: ['S256'],
    claims_supported: ['sub', 'iss', 'aud', 'exp', 'nbf', 'iat', 'jti', 'email', 'email_verified', 'name'],
  }
  return new Response(JSON.stringify(metadata), {
    status: 200,
    headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
  })
}

/** Rewrite a protected-resource document's `resource` without the trailing
 *  slash the gateway adds. */
export async function withExactResource(response: Response): Promise<Response> {
  if (!response.ok) return response
  let body: Record<string, unknown>
  try {
    body = (await response.clone().json()) as Record<string, unknown>
  } catch {
    return response
  }
  if (typeof body.resource !== 'string') return response
  body.resource = body.resource.replace(/\/+$/, '')
  const headers = new Headers(response.headers)
  headers.delete('content-length')
  return new Response(JSON.stringify(body), { status: response.status, headers })
}

/** Preflight for the discovery documents (claude.ai sends one). */
export function discoveryPreflightResponse(request: Request): Response {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': request.headers.get('Origin') ?? '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, Mcp-Session-Id, Mcp-Protocol-Version',
      Vary: 'Origin',
    },
  })
}

function continueCors(request: Request, allowedOrigins: ReadonlyArray<string>): Record<string, string> {
  const origin = request.headers.get('Origin') ?? ''
  return {
    'Access-Control-Allow-Origin': allowedOrigins.includes(origin) ? origin : allowedOrigins[0] ?? 'null',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, Better-Auth-Cookie',
    Vary: 'Origin',
  }
}

export function oauthContinuePreflightResponse(request: Request, allowedOrigins: ReadonlyArray<string>): Response {
  return new Response(null, { status: 204, headers: continueCors(request, allowedOrigins) })
}

/**
 * Runs Better Auth's authorize for an OAuth query string with the given
 * session headers and returns its (redirect) response. In a Convex app:
 * `(query, headers) => createAuth(ctx).handler(new Request(
 *    `${siteUrl}/api/auth/mcp/authorize?${query}`, { headers }))` — in-process,
 * so it works whatever the deployment's public address is.
 */
export type RunAuthorize = (query: string, headers: Record<string, string>) => Promise<Response>

/**
 * POST { query } with the sign-in page's session (`Better-Auth-Cookie`, or
 * `Authorization: Bearer` for scripts): run authorize and return
 * `{ location }`, the client's redirect URL carrying the code.
 */
export async function oauthContinueResponse(
  request: Request,
  runAuthorize: RunAuthorize,
  allowedOrigins: ReadonlyArray<string>,
): Promise<Response> {
  const cors = continueCors(request, allowedOrigins)
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...cors } })

  const authHeader = request.headers.get('Authorization')
  const cookieHeader = request.headers.get('Better-Auth-Cookie')
  if (!authHeader?.startsWith('Bearer ') && !cookieHeader) {
    return json(401, { error: 'Missing session' })
  }
  let query = ''
  try {
    const body = (await request.json()) as { query?: string }
    query = (body.query ?? '').replace(/^\?/, '')
  } catch {
    // fall through
  }
  if (!query) return json(400, { error: 'Missing authorize query' })

  const headers: Record<string, string> = {}
  if (authHeader) headers.Authorization = authHeader
  if (cookieHeader) headers['Better-Auth-Cookie'] = cookieHeader
  const resp = await runAuthorize(query, headers)
  const location = resp.headers.get('location')
  // A redirect to the client carries `code` (or an OAuth `error`); anything
  // else is the sign-in page again, i.e. the session was not accepted. (Not a
  // path test: a client's own callback is often …/auth/callback.)
  if (!location || !/[?&](code|error)=/.test(location)) {
    return json(401, { error: 'Authorization did not complete', status: resp.status })
  }
  return json(200, { location })
}
