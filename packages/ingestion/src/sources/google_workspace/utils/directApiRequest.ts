
// Direct API request wrapper with exponential backoff retries
// Mimics makeNangoProxyRequest interface but uses direct API calls with domain-wide delegation tokens

import { makeDirectApiRequest } from '../../../nango/nangoAuth'

/**
 * Make direct API request with exponential backoff retries
 * This wrapper mimics the makeNangoProxyRequest interface but bypasses Nango proxy
 * and uses direct API calls with domain-wide delegation tokens
 */
export async function makeDirectApiRequestWithRetries({
  connectionId,
  providerConfigKey,
  endpoint,
  params,
  secretKey,
  accessToken,
  baseUrl = 'https://www.googleapis.com',
  maxRetries = 3,
}: {
  connectionId: string // Not used for auth, but kept for interface compatibility
  providerConfigKey: string // Not used for auth, but kept for interface compatibility
  endpoint: string
  params: Record<string, any>
  secretKey?: string // Not used, but kept for interface compatibility
  accessToken: string // Required - domain-wide delegation access token
  baseUrl?: string
  maxRetries?: number
}): Promise<any> {
  let lastError: Error | null = null
  let retryCount = 0

  while (retryCount <= maxRetries) {
    try {
      const response = await makeDirectApiRequest({
        endpoint,
        params,
        accessToken,
        baseUrl,
      })

      // Success - return response
      if (retryCount > 0) {
        console.log(
          `✅ Request succeeded after ${retryCount} retry${retryCount > 1 ? 'ies' : ''}`,
        )
      }

      return response
    } catch (error: any) {
      lastError = error

      // Check if error is retryable
      const isRetryable = isRetryableError(error)

      if (!isRetryable || retryCount >= maxRetries) {
        // Not retryable or max retries reached
        throw error
      }

      // Calculate exponential backoff delay
      const delayMs = Math.min(1000 * Math.pow(2, retryCount), 30000) // Max 30 seconds
      retryCount++

      console.log(
        `⚠️ Request failed (attempt ${retryCount}/${maxRetries + 1}), retrying in ${delayMs}ms...`,
        error.message,
      )

      // Wait before retrying
      await new Promise((resolve) => setTimeout(resolve, delayMs))
    }
  }

  // Should never reach here, but TypeScript needs it
  throw lastError || new Error('Request failed after all retries')
}

/**
 * Determine if an error is retryable
 * Retry on:
 * - 429 (Rate limit)
 * - 500-599 (Server errors)
 * - Network errors
 */
function isRetryableError(error: any): boolean {
  // Network errors
  if (error.message && error.message.includes('fetch failed')) {
    return true
  }

  // HTTP errors
  if (error.message) {
    // Check for 429 rate limit
    if (error.message.includes('429')) {
      return true
    }

    // Check for 5xx server errors
    if (error.message.match(/\b5\d{2}\b/)) {
      return true
    }

    // Check for specific error messages
    if (
      error.message.includes('ECONNRESET') ||
      error.message.includes('ETIMEDOUT') ||
      error.message.includes('ENOTFOUND')
    ) {
      return true
    }
  }

  return false
}
