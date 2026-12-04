
/**
 * Resolve a source's persisted config into its effective config, pulling
 * any secret credential out of a Convex env var at runtime.
 *
 * This is the source-side analogue of
 * `lib/dataWarehouse/resolveCredential.ts`: the row stored in the Convex
 * DB (`sources.config`) holds only a POINTER — `credentialEnvVar`, the
 * name of the env var where the secret JSON actually lives — plus
 * non-secret config (baseUrl, lookback floor, etc.). The secret value
 * never enters the Convex DB and never flows through workflow arguments;
 * it is read via `process.env` only here, inside the `'use node'` action
 * handler that makes the upstream API/DB call.
 *
 * Two pointer shapes are supported, and they compose:
 *
 *   `credentialEnvVar` — ONE env var holding a JSON object of credential
 *   fields, merged in whole:
 *     sources.config:   { credentialEnvVar: "GADGET_SLIDERULE_CREDENTIAL",
 *                         appName, ... }
 *     process.env[ref]: '{"apiKey":"…"}'
 *
 *   `secretEnvVars` — a map of { configField: ENV_VAR_NAME }, where each
 *   env var holds that ONE field's value as a plain string. Use this when
 *   the non-secret half of a credential (a user name, a partner id) is
 *   worth keeping in source control next to the rest of the config, and
 *   only the genuinely secret halves need hiding:
 *     sources.config:   { userId: "SVC_Nexus", partnerId: "2234",
 *                         secretEnvVars: {
 *                           password: "AUSTIN_WEALTH_ORION_PASSWORD",
 *                           partnerSecret: "AUSTIN_WEALTH_ORION_SECRET" } }
 *     process.env[...]: the bare password / secret, not JSON.
 *
 * Backwards compatible: a config with NEITHER pointer is returned
 * unchanged. That keeps legacy plaintext rows working during cutover and
 * lets ad-hoc syncs (`overrideSourceConfig`) pass inline secrets.
 */
export function resolveSourceConfig({
  sourceConfig,
}: {
  sourceConfig: unknown
}): Record<string, unknown> {
  const parsed =
    typeof sourceConfig === 'string'
      ? JSON.parse(sourceConfig)
      : (sourceConfig ?? {})

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Source config is missing or invalid')
  }

  return resolvePerFieldSecrets({
    config: resolveCredentialBlob({
      config: parsed as Record<string, unknown>,
    }),
  })
}

/** `credentialEnvVar` → merge in a whole JSON object of credential fields. */
function resolveCredentialBlob({
  config,
}: {
  config: Record<string, unknown>
}): Record<string, unknown> {
  const ref = config.credentialEnvVar

  // No pointer → legacy/inline config. Return as-is.
  if (typeof ref !== 'string' || ref.length === 0) {
    return config
  }

  const raw = process.env[ref]
  if (!raw) {
    throw new Error(
      `Source credential env var "${ref}" is not set on this deployment. ` +
        `Set it in Convex env vars (or the upstream Vercel project) and redeploy.`,
    )
  }

  let secret: Record<string, unknown>
  try {
    const decoded = JSON.parse(raw)
    if (!decoded || typeof decoded !== 'object') {
      throw new Error('not an object')
    }
    secret = decoded as Record<string, unknown>
  } catch {
    throw new Error(
      `Source credential env var "${ref}" must contain a JSON object of ` +
        `credential fields (e.g. {"userId":"…","password":"…"}).`,
    )
  }

  // Non-secret config fields (baseUrl, limit, lookback floor, …) win over
  // anything in the secret blob; the pointer itself is dropped.
  const { credentialEnvVar: _drop, ...nonSecret } = config
  return { ...secret, ...nonSecret }
}

/** `secretEnvVars` → fill named config fields from one env var each. */
function resolvePerFieldSecrets({
  config,
}: {
  config: Record<string, unknown>
}): Record<string, unknown> {
  const refs = config.secretEnvVars

  // No map → nothing to fill in.
  if (!refs || typeof refs !== 'object' || Array.isArray(refs)) {
    return config
  }

  const { secretEnvVars: _drop, ...resolved } = config

  for (const [field, ref] of Object.entries(refs as Record<string, unknown>)) {
    if (typeof ref !== 'string' || ref.length === 0) {
      throw new Error(
        `Source config secretEnvVars.${field} must be the NAME of an env ` +
          `var holding that field's value, not the value itself.`,
      )
    }

    const value = process.env[ref]
    if (!value) {
      throw new Error(
        `Source credential env var "${ref}" (config field "${field}") is ` +
          `not set on this deployment. Set it in Convex env vars (or the ` +
          `upstream Vercel project) and redeploy.`,
      )
    }

    // The env var is the authority for a secret field: an inline value of
    // the same name would be a leftover from the pre-pointer shape.
    resolved[field] = value
  }

  return resolved
}
