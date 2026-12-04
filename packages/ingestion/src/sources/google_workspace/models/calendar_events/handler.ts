
// Google Workspace Calendar Events model handler (wrapper around google-calendar handler)
// Uses domain-wide delegation to fetch calendars for all workspace users

import {
  CalendarSyncTokenExpiredError,
  googleCalendarEventsHandler,
} from '../../../google_calendar/models/events/handler'
import { ModelHandler, SyncConfig } from '../../../types'

import { generateAccessTokenForUser } from '../../utils/auth'
import { makeDirectApiRequest } from '../../../../nango/nangoAuth'
import { makeDirectApiRequestWithRetries } from '../../utils/directApiRequest'

// Re-export for use by other modules
export { CalendarSyncTokenExpiredError }

/**
 * Google Workspace Calendar Events model handler
 * Wraps the existing googleCalendarEventsHandler but uses domain-wide delegation
 * instead of Nango proxy
 */
export const workspaceCalendarEventsHandler: ModelHandler = {
  tableName: 'google_calendar_events',

  /**
   * Fetch events from Google Calendar API using domain-wide delegation
   * Extracts user email from stream metadata and generates token for that user
   */
  async fetchRecords({
    syncConfig,
    stream,
    pageToken,
    syncToken,
    lastSyncTimestamp,
    limit,
  }: {
    syncConfig: SyncConfig
    stream: {
      identifier: string
      metadata?: { userEmail?: string }
    }
    pageToken: string | null
    syncToken?: string | null
    lastSyncTimestamp?: number | null
    limit: number
  }): Promise<{
    records: any[]
    nextPageToken: string | null
    nextSyncToken: string | null
    hasMore: boolean
  }> {
    console.log(
      `📅 Fetching Google Calendar events for stream: ${stream.identifier}, pageToken: ${pageToken || 'none'}, syncToken: ${syncToken || 'none'}, lastSyncTimestamp: ${lastSyncTimestamp ? new Date(lastSyncTimestamp).toISOString() : 'none'}`,
    )
    console.log(
      `📋 Stream metadata: ${JSON.stringify(stream.metadata || {}, null, 2)}`,
    )

    // Extract user email from stream metadata
    const userEmail = stream.metadata?.userEmail
    if (!userEmail) {
      console.error(
        `❌ Missing userEmail in stream metadata! Stream: ${stream.identifier}, Metadata: ${JSON.stringify(stream.metadata || {})}`,
      )
      throw new Error(
        `Missing userEmail in stream metadata for calendar: ${stream.identifier}. Metadata received: ${JSON.stringify(stream.metadata || {})}`,
      )
    }

    console.log(
      `👤 Using domain-wide delegation for user: ${userEmail}, calendar: ${stream.identifier}`,
    )

    // Generate access token for this user using domain-wide delegation
    const accessToken = await generateAccessTokenForUser({
      syncConfig,
      userEmail,
      scopes: ['https://www.googleapis.com/auth/calendar.readonly'],
    })

    // Helper to make the API request
    const makeRequest = async ({
      useSyncToken,
      useTimestamp,
    }: {
      useSyncToken: boolean
      useTimestamp: boolean
    }) => {
      // Determine lookback limits based on what we're using
      let lookbackLimits = syncConfig.source.config
      if (useTimestamp && lastSyncTimestamp) {
        lookbackLimits = {
          sync_lookback_timestamp_limit: new Date(
            lastSyncTimestamp,
          ).toISOString(),
        }
      }

      const apiRequest = this.buildApiRequest(
        pageToken,
        useSyncToken ? syncToken || null : null,
        lookbackLimits,
      )

      return makeDirectApiRequestWithRetries({
        connectionId:
          syncConfig.source.nangoConnection!.nangoProviderConnectionId,
        providerConfigKey: syncConfig.source.nangoConnection!.providerConfigKey,
        endpoint: apiRequest.endpoint.replace(
          '{calendarId}',
          stream.identifier,
        ),
        params: {
          ...apiRequest.params,
          maxResults: limit,
        },
        accessToken,
        baseUrl: 'https://www.googleapis.com',
      })
    }

    let response: any

    // If we have a syncToken, try incremental sync first
    if (syncToken) {
      try {
        response = await makeRequest({
          useSyncToken: true,
          useTimestamp: false,
        })
      } catch (error: any) {
        // Google Calendar API returns 410 when syncToken is expired
        const isSyncTokenExpired =
          error.message?.includes('410') ||
          error.message?.includes('fullSyncRequired') ||
          error.message?.includes('Sync token is no longer valid')

        if (isSyncTokenExpired && lastSyncTimestamp) {
          // Fallback to timestamp-based sync
          console.warn(
            `⚠️ Workspace Google Calendar: Sync token expired, falling back to lastSyncTimestamp: ${new Date(lastSyncTimestamp).toISOString()}`,
            {
              calendarId: stream.identifier,
              userEmail,
              syncToken,
              lastSyncTimestamp: new Date(lastSyncTimestamp).toISOString(),
            },
          )
          response = await makeRequest({
            useSyncToken: false,
            useTimestamp: true,
          })
        } else if (isSyncTokenExpired) {
          // No lastSyncTimestamp to fallback to
          console.warn(
            `⚠️ Workspace Google Calendar: Sync token expired, no lastSyncTimestamp available`,
            {
              calendarId: stream.identifier,
              userEmail,
              syncToken,
              error: error.message?.substring(0, 500),
            },
          )
          throw new CalendarSyncTokenExpiredError(
            `Google Calendar sync token has expired for calendar ${stream.identifier} (user: ${userEmail}). No lastSyncTimestamp available for recovery.`,
          )
        } else {
          // Re-throw unexpected errors
          console.error(`❌ Workspace Google Calendar: Unexpected API error`, {
            calendarId: stream.identifier,
            userEmail,
            syncToken,
            error: error.message,
          })
          throw error
        }
      }
    } else if (lastSyncTimestamp) {
      // No syncToken but we have lastSyncTimestamp - use timestamp-based recovery
      console.log(
        `📅 No syncToken, using lastSyncTimestamp for recovery: ${new Date(lastSyncTimestamp).toISOString()}`,
      )
      response = await makeRequest({ useSyncToken: false, useTimestamp: true })
    } else {
      // Initial sync - no syncToken or lastSyncTimestamp
      response = await makeRequest({ useSyncToken: false, useTimestamp: false })
    }

    console.log(
      `✅ Fetched ${response.items?.length || 0} events from Google Calendar`,
    )

    return {
      records: response.items || [],
      nextPageToken: response.nextPageToken || null,
      nextSyncToken: response.nextSyncToken || null,
      hasMore: !!response.nextPageToken,
    }
  },

  /**
   * Discover streams (calendars) for all workspace users
   * Fetches users directly from Admin Directory API, then gets calendars for each
   */
  async discoverStreams({ syncConfig }: { syncConfig: SyncConfig }): Promise<
    Array<{
      streamIdentifier: string
      streamMetadata?: any
    }>
  > {
    console.log(
      '🔍 Discovering Google Calendar streams for all workspace users...',
    )

    // Get admin email from config
    const adminEmail =
      syncConfig.source.config?.adminEmail

    if (!adminEmail) {
      throw new Error('adminEmail is required in syncConfig.source.config')
    }

    // Extract domain from admin email
    const domain = adminEmail.split('@')[1]
    if (!domain) {
      throw new Error(`Invalid admin email format: ${adminEmail}`)
    }

    // Generate access token for admin to fetch users
    const adminAccessToken = await generateAccessTokenForUser({
      syncConfig,
      userEmail: adminEmail,
      scopes: ['https://www.googleapis.com/auth/admin.directory.user.readonly'],
    })

    // Fetch all users from Admin Directory API
    console.log(`👥 Fetching users from domain: ${domain}`)
    const users: Array<{ primaryEmail: string; suspended?: boolean }> = []
    let pageToken: string | null = null

    do {
      const usersResponse = await makeDirectApiRequest({
        endpoint: '/admin/directory/v1/users',
        params: {
          domain,
          maxResults: 500,
          projection: 'full',
          orderBy: 'email',
          ...(pageToken ? { pageToken } : {}),
        },
        accessToken: adminAccessToken,
        baseUrl: 'https://admin.googleapis.com',
      })

      if (usersResponse.users) {
        users.push(...usersResponse.users)
      }

      pageToken = usersResponse.nextPageToken || null
    } while (pageToken)

    console.log(`✅ Found ${users.length} users in workspace`)

    // For each user, fetch their calendars
    const streamMap = new Map<
      string,
      { streamIdentifier: string; streamMetadata?: any }
    >()

    for (const user of users) {
      // Skip suspended users
      if (user.suspended) {
        console.log(`⏭️ Skipping suspended user: ${user.primaryEmail}`)
        continue
      }

      try {
        // Generate access token for this user
        const userAccessToken = await generateAccessTokenForUser({
          syncConfig,
          userEmail: user.primaryEmail,
          scopes: ['https://www.googleapis.com/auth/calendar.readonly'],
        })

        // Fetch calendars for this user
        console.log(`📅 Fetching calendars for user: ${user.primaryEmail}`)
        const calendarsResponse = await makeDirectApiRequest({
          endpoint: '/calendar/v3/users/me/calendarList',
          params: {
            maxResults: 500,
          },
          accessToken: userAccessToken,
          baseUrl: 'https://www.googleapis.com',
        })

        // Add each calendar as a stream
        for (const calendar of calendarsResponse.items || []) {
          if (calendar.kind === 'calendar#calendarListEntry') {
            // Skip Google public calendars (holidays, sports, etc.)
            if (calendar.id.endsWith('@group.v.calendar.google.com')) {
              console.log(
                `  ⏭️  Skipping public calendar: ${calendar.id} (${calendar.summary})`,
              )
              continue
            }

            // Only include calendars owned by this user (not shared calendars)
            // A calendar is owned if:
            // - It's the user's primary calendar (id === userEmail or id === 'primary')
            // - The user has 'owner' accessRole
            const isOwnCalendar =
              calendar.id === user.primaryEmail ||
              calendar.id === 'primary' ||
              calendar.accessRole === 'owner'

            if (!isOwnCalendar) {
              console.log(
                `  ⏭️  Skipping shared calendar: ${calendar.id} (${calendar.summary}) - owned by someone else`,
              )
              continue
            }

            // Use calendar ID as the key to deduplicate
            // If a calendar appears multiple times, we only want one stream (the owner's)
            if (!streamMap.has(calendar.id)) {
              streamMap.set(calendar.id, {
                streamIdentifier: calendar.id,
                streamMetadata: {
                  userEmail: user.primaryEmail, // The owner of the calendar
                  calendarName: calendar.summary,
                  calendarId: calendar.id,
                },
              })
              console.log(
                `  ✓ Added calendar stream: ${calendar.id} (owner: ${user.primaryEmail})`,
              )
            } else {
              console.log(
                `  ⏭️  Skipping duplicate calendar: ${calendar.id} (already added for owner)`,
              )
            }
          }
        }

        console.log(
          `✅ Found ${calendarsResponse.items?.length || 0} calendars for ${user.primaryEmail}`,
        )
      } catch (error: any) {
        // Skip users without calendar access (log warning but continue)
        console.warn(
          `⚠️ Failed to fetch calendars for ${user.primaryEmail}: ${error.message}`,
        )
        continue
      }
    }

    const streams = Array.from(streamMap.values())

    console.log(
      `✅ Discovered ${streams.length} calendar streams for ${users.length} users`,
    )
    return streams
  },

  /**
   * Build API request configuration (same as original handler)
   */
  buildApiRequest(
    pageToken: string | null,
    syncToken: string | null,
    lookbackLimits?: {
      sync_lookback_token_limit?: string
      sync_lookback_timestamp_limit?: string
      sync_lookforward_timestamp?: string
    },
  ): {
    endpoint: string
    params: Record<string, any>
  } {
    // Reuse the same logic from googleCalendarEventsHandler
    return googleCalendarEventsHandler.buildApiRequest(
      pageToken,
      syncToken,
      lookbackLimits,
    )
  },
}
