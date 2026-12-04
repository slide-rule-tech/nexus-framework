
// Helper functions for retrieving credentials from Nango

import { getNangoConnection } from '../../../nango/nangoAuth'

/**
 * Get service account credentials from Nango connection
 */
export async function getServiceAccountCredentials({
  connectionId,
  providerConfigKey,
  secretKey,
}: {
  connectionId: string
  providerConfigKey: string
  secretKey: string
}): Promise<{
  serviceAccountEmailAddress: string
  privateKey: string
}> {
  const connection = await getNangoConnection({
    connectionId,
    providerConfigKey,
    secretKey,
  })

  const credentials = connection.credentials as any

  if (!credentials.serviceAccountEmailAddress || !credentials.privateKey) {
    throw new Error(
      'Missing service account credentials: serviceAccountEmailAddress and privateKey are required',
    )
  }

  return {
    serviceAccountEmailAddress: credentials.serviceAccountEmailAddress,
    privateKey: credentials.privateKey,
  }
}
