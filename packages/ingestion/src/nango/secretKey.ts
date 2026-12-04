/**
 * The Nango secret key and host, read from the environment of whatever mounts
 * this library (the app — a Convex component cannot read env).
 *
 *   NANGO_SECRET_KEY   required for any `nango` integration
 *   NANGO_HOST         optional; defaults to https://api.nango.dev
 *
 * The monorepo had a second key (`NANGO_SECRET_KEY_PROD`) for connections
 * tagged with a Nango environment. A single-tenant deployment talks to one
 * Nango environment, so the tag is accepted and ignored.
 */

export type NangoEnvironment = 'dev' | 'prod'

export function getNangoSecretKey(_env?: NangoEnvironment | null): string {
  const key = process.env.NANGO_SECRET_KEY
  if (!key) {
    throw new Error(
      'NANGO_SECRET_KEY is not set on this deployment; it is required to read through a Nango connection',
    )
  }
  return key
}

export function getNangoHost(): string {
  return (process.env.NANGO_HOST || 'https://api.nango.dev').replace(/\/+$/, '')
}
