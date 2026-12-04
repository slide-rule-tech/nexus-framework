
// Google Calendar Events model handler

import { ModelHandler, SyncConfig } from '../../../types'

import { GoogleCalendarEvent } from './types'
import { makeNangoProxyRequest } from '../../../../nango/nangoAuth'

/**
 * Custom error for expired sync token (requires full refresh)
 */
export class CalendarSyncTokenExpiredError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CalendarSyncTokenExpiredError'
  }
}

/**
 * Google Calendar Events model handler
 * Implements the ModelHandler interface for Google Calendar Events
 */
export const googleCalendarEventsHandler: ModelHandler = {
  tableName: 'google_calendar_events',

  /**
   * Fetch events from Google Calendar API
   * Events are streamable - each calendar is a separate stream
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
    }
    pageToken: string | null
    syncToken?: string | null
    lastSyncTimestamp?: number | null
    limit: number
  }): Promise<{
    records: GoogleCalendarEvent[]
    nextPageToken: string | null
    nextSyncToken: string | null
    hasMore: boolean
  }> {
    console.log(
      `📅 Fetching Google Calendar events for stream: ${stream.identifier}, pageToken: ${pageToken || 'none'}, syncToken: ${syncToken || 'none'}, lastSyncTimestamp: ${lastSyncTimestamp ? new Date(lastSyncTimestamp).toISOString() : 'none'}`,
    )

    const secretKey = process.env.NANGO_SECRET_KEY

    if (
      !syncConfig.source.nangoConnection?.nangoProviderConnectionId ||
      !syncConfig.source.nangoConnection?.providerConfigKey ||
      !secretKey
    ) {
      throw new Error(
        'Missing required metadata: nangoProviderConnectionId, providerConfigKey, secretKey',
      )
    }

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

      return makeNangoProxyRequest({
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
        secretKey,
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
            `⚠️ Google Calendar: Sync token expired, falling back to lastSyncTimestamp: ${new Date(lastSyncTimestamp).toISOString()}`,
            {
              calendarId: stream.identifier,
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
            `⚠️ Google Calendar: Sync token expired, no lastSyncTimestamp available`,
            {
              calendarId: stream.identifier,
              syncToken,
              error: error.message?.substring(0, 500),
            },
          )
          throw new CalendarSyncTokenExpiredError(
            `Google Calendar sync token has expired for calendar ${stream.identifier}. No lastSyncTimestamp available for recovery.`,
          )
        } else {
          // Re-throw unexpected errors
          console.error(`❌ Google Calendar: Unexpected API error`, {
            calendarId: stream.identifier,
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
      // Stamp each event with the calendar it was read from.
      //
      // Google puts calendarId in the REQUEST path
      // (/calendars/{calendarId}/events) and never in the item, so the caller
      // is the only party that knows which calendar a copy came from. That is
      // usually recoverable from the payload -- `attendees[].self`,
      // `organizer.self`, or the calendar address encoded in `htmlLink`'s
      // base64 `eid` -- but NOT for a deleted event: those come back as
      // {etag, id, kind, status} with no htmlLink and no attendees, which is
      // 69% of all cancellations in the largest workspace we sync.
      //
      // That is exactly the case where the calendar matters most, because a
      // deletion is a per-calendar fact: one attendee removing a meeting from
      // their calendar says nothing about whether it still happens for
      // everyone else. Without this field there is no way to tell those apart
      // downstream.
      //
      // The envelope's `_stream_id` carries the same value today and is what
      // existing rows have; this puts it in the record itself so it survives
      // independently of envelope conventions.
      records: (response.items || []).map((item: any) => ({
        ...item,
        _calendar_id: stream.identifier,
      })),
      nextPageToken: response.nextPageToken || null,
      nextSyncToken: response.nextSyncToken || null,
      hasMore: !!response.nextPageToken,
    }
  },

  /**
   * Discover streams (calendars) for Google Calendar Events
   * This fetches calendars directly from the API
   */
  async discoverStreams({ syncConfig }: { syncConfig: SyncConfig }): Promise<
    Array<{
      streamIdentifier: string
      streamMetadata?: any
    }>
  > {
    console.log('🔍 Discovering Google Calendar streams from API...')

    const secretKey = process.env.NANGO_SECRET_KEY

    if (
      !syncConfig.source.nangoConnection?.nangoProviderConnectionId ||
      !syncConfig.source.nangoConnection?.providerConfigKey ||
      !secretKey
    ) {
      throw new Error(
        'Missing required metadata: nangoProviderConnectionId, providerConfigKey, secretKey',
      )
    }

    // Fetch calendars from API
    const response = await makeNangoProxyRequest({
      connectionId:
        syncConfig.source.nangoConnection!.nangoProviderConnectionId,
      providerConfigKey: syncConfig.source.nangoConnection!.providerConfigKey,
      endpoint: '/calendar/v3/users/me/calendarList',
      params: {
        maxResults: 500,
      },
      secretKey,
    })

    // Extract unique calendar IDs
    const streamMap = new Map<
      string,
      { streamIdentifier: string; streamMetadata?: any }
    >()

    for (const calendar of response.items || []) {
      if (calendar.kind === 'calendar#calendarListEntry') {
        streamMap.set(calendar.id, {
          streamIdentifier: calendar.id,
          streamMetadata: {
            calendarName: calendar.summary,
            calendarId: calendar.id,
          },
        })
      }
    }

    const streams = Array.from(streamMap.values())

    console.log(`✅ Discovered ${streams.length} calendar streams from API`)
    return streams
  },

  /**
   * Build API request configuration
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
    // Validate timestamp lookback limit (Google Calendar has ~6 month limit)
    if (lookbackLimits?.sync_lookback_timestamp_limit) {
      const lookbackDate = new Date(
        lookbackLimits.sync_lookback_timestamp_limit,
      )
      const sixMonthsAgo = new Date()
      sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 6)

      if (lookbackDate < sixMonthsAgo) {
        throw new Error(
          'Google Calendar API does not support sync_lookback_timestamp_limit older than 6 months. ' +
            `Provided: ${lookbackLimits.sync_lookback_timestamp_limit}, ` +
            `Minimum allowed: ${sixMonthsAgo.toISOString()}`,
        )
      }
    }

    // For Google Calendar API:
    // - syncToken: Used for incremental sync (what changed since last sync)
    // - pageToken: Used for pagination within a single sync
    // - timeMin: Used for filtering the time range (lookback limits) - only during full sync
    // syncToken and pageToken can be used together during incremental pagination
    // timeMin can be used during full sync but NOT during incremental sync (must be consistent)

    const params: Record<string, any> = {
      maxResults: 500,
      singleEvents: true,
    }

    // Add syncToken if provided (incremental sync)
    if (syncToken) {
      params.syncToken = syncToken
    }

    // Add pageToken if provided (pagination)
    if (pageToken) {
      params.pageToken = pageToken
    }

    // Only apply timeMin filter during full sync (no syncToken)
    if (!syncToken && lookbackLimits?.sync_lookback_timestamp_limit) {
      params.timeMin = lookbackLimits.sync_lookback_timestamp_limit
      console.log(`🔍 Applied timeMin filter: ${params.timeMin}`)
    }

    // Apply timeMax filter during full sync (no syncToken)
    if (!syncToken) {
      // Set timeMax to one year in the future if not provided
      if (lookbackLimits?.sync_lookforward_timestamp) {
        params.timeMax = lookbackLimits.sync_lookforward_timestamp
      } else {
        const oneYearFuture = new Date()
        oneYearFuture.setFullYear(oneYearFuture.getFullYear() + 1)
        params.timeMax = oneYearFuture.toISOString()
      }
      console.log(`🔍 Applied timeMax filter: ${params.timeMax}`)
    }

    return {
      endpoint: '/calendar/v3/calendars/{calendarId}/events',
      params,
    }
  },
}
