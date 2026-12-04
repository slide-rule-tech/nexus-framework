// Auth utilities for Google Workspace domain-wide delegation.
//
// Ported from the monorepo, where the JWT was signed with Node's `crypto`.
// Here it is signed with WebCrypto (RSASSA-PKCS1-v1_5 / SHA-256 — the same
// RS256), so the whole source runs in the default Convex runtime.
//
// Two small caches, both in the memory of the running action only: the
// service-account key (one Nango read per action instead of one per request)
// and the minted token per (service account, user, scopes), reused until five
// minutes before it expires. Neither is ever written anywhere.

import { getNangoSecretKey } from '../../../nango/secretKey'
import { base64ToBytes, bytesToBase64Url, utf8ToBase64Url } from '../../../lib/bytes'
import { getServiceAccountCredentials } from './nangoHelpers'

const credentialCache = new Map<
  string,
  Promise<{ serviceAccountEmailAddress: string; privateKey: string }>
>()
const tokenCache = new Map<string, { token: string; expiresAt: number }>()

/**
 * Generate JWT token for Google Service Account with domain-wide delegation
 */
export async function generateJWT({
  serviceAccountEmail,
  privateKey,
  scopes,
  subject,
}: {
  serviceAccountEmail: string
  privateKey: string
  scopes: string[]
  subject: string
}): Promise<string> {
  const now = Math.floor(Date.now() / 1000)

  const payload = {
    iss: serviceAccountEmail,
    scope: scopes.join(' '),
    aud: 'https://oauth2.googleapis.com/token',
    sub: subject, // This is the key for domain-wide delegation
    iat: now,
    exp: now + 3600, // 1 hour expiration
  }
  const header = { alg: 'RS256', typ: 'JWT' }

  const signingInput = `${utf8ToBase64Url(JSON.stringify(header))}.${utf8ToBase64Url(
    JSON.stringify(payload),
  )}`
  const signature = await signWithPrivateKey(signingInput, privateKey)
  return `${signingInput}.${signature}`
}

/**
 * Exchange JWT for access token
 */
export async function exchangeJWTForToken({
  jwt,
}: {
  jwt: string
}): Promise<string> {
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }).toString(),
  })

  if (!response.ok) {
    const errorText = await response.text()
    throw new Error(`Token exchange failed: ${response.status} - ${errorText}`)
  }

  const data = (await response.json()) as any
  return data.access_token
}

/**
 * Generate access token for a specific user using domain-wide delegation
 */
export async function generateAccessTokenForUser({
  syncConfig,
  userEmail,
  scopes,
}: {
  syncConfig: any
  userEmail: string
  scopes: string[]
}): Promise<string> {
  const secretKey = getNangoSecretKey(
    syncConfig.source?.nangoConnection?.nangoEnvironment,
  )
  const connectionId: string =
    syncConfig.source.nangoConnection!.nangoProviderConnectionId
  const providerConfigKey: string =
    syncConfig.source.nangoConnection!.providerConfigKey

  const tokenKey = `${providerConfigKey}:${connectionId}:${userEmail}:${[...scopes]
    .sort()
    .join(' ')}`
  const cached = tokenCache.get(tokenKey)
  if (cached && cached.expiresAt > Date.now()) return cached.token

  // Get service account credentials from Nango (once per running action)
  const credentialKey = `${providerConfigKey}:${connectionId}`
  let pending = credentialCache.get(credentialKey)
  if (!pending) {
    pending = getServiceAccountCredentials({
      connectionId,
      providerConfigKey,
      secretKey,
    })
    credentialCache.set(credentialKey, pending)
    pending.catch(() => credentialCache.delete(credentialKey))
  }
  const credentials = await pending

  const jwt = await generateJWT({
    serviceAccountEmail: credentials.serviceAccountEmailAddress,
    privateKey: credentials.privateKey,
    scopes,
    subject: userEmail,
  })
  const accessToken = await exchangeJWTForToken({ jwt })
  // Google issues one-hour tokens; stop reusing five minutes early.
  tokenCache.set(tokenKey, {
    token: accessToken,
    expiresAt: Date.now() + 55 * 60 * 1000,
  })
  return accessToken
}

/** RS256 over WebCrypto. The key is the service account's PKCS#8 PEM. */
async function signWithPrivateKey(
  data: string,
  privateKey: string,
): Promise<string> {
  try {
    const pem = privateKey.replace(/\\n/g, '\n').trim()
    const body = pem
      .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----/, '')
      .replace(/-----END [A-Z ]*PRIVATE KEY-----/, '')
      .replace(/\s+/g, '')
    const key = await crypto.subtle.importKey(
      'pkcs8',
      base64ToBytes(body) as unknown as ArrayBuffer,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['sign'],
    )
    const signature = await crypto.subtle.sign(
      'RSASSA-PKCS1-v1_5',
      key,
      new TextEncoder().encode(data),
    )
    return bytesToBase64Url(new Uint8Array(signature))
  } catch (error) {
    throw new Error(`RSA signing failed: ${(error as Error).message}`)
  }
}
