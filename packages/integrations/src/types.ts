/**
 * How an integration's credential is found. The component only STORES this:
 * a component cannot read the app's environment or run Node, so resolving
 * `auth` into a usable secret is the app's job.
 *
 * - `env`     — the secret (or connection string) is in the named env var.
 * - `nango`   — a Nango connection; the app proxies through Nango.
 * - `machine` — the credential lives on the machine that runs the job (a
 *               collector with its own login), never in the app.
 */
export type IntegrationAuth =
  | { kind: 'env'; envVar: string }
  | { kind: 'nango'; connectionId: string; providerConfigKey: string }
  | { kind: 'machine' }

export type IntegrationStatus = 'active' | 'disabled' | 'error'

export type Integration = {
  id: string
  name: string
  type: string
  auth: IntegrationAuth
  settings: unknown
  status: IntegrationStatus
  createdAt: number
  updatedAt: number
}
