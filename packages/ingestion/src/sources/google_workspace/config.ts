
// Google Workspace source configuration

import { SourceConfig } from '../types'
import { workspaceUsersHandler } from './models/users/handler'
import { workspaceCalendarEventsHandler } from './models/calendar_events/handler'
import { workspaceGmailMessagesHandler } from './models/gmail_messages/handler'
import { workspaceGmailMessageBodiesHandler } from './models/gmail_message_bodies/handler'
import { workspaceDrivesHandler } from './models/drive_drives/handler'
import { workspaceDriveFilesHandler } from './models/drive_files/handler'
import { workspaceGmailLabelsHandler } from './models/gmail_labels/handler'

/**
 * Google Workspace source configuration
 * Defines the models and their execution order for Google Workspace sync
 */
export const googleWorkspaceSourceConfig: SourceConfig = {
  sourceType: 'google-workspace',
  models: [
    {
      modelType: 'WorkspaceUsers',
      handler: workspaceUsersHandler,
      executionOrder: 1,
      isStreamable: false, // Users model fetches all users in one go
    },
    {
      modelType: 'WorkspaceCalendarEvents',
      handler: workspaceCalendarEventsHandler,
      executionOrder: 2,
      dependsOn: ['WorkspaceUsers'],
      isStreamable: true, // Events are streamed per calendar
      streamDiscovery: 'api', // Discover streams from API (fetches users and calendars)
    },
    {
      modelType: 'WorkspaceGmailMessages',
      handler: workspaceGmailMessagesHandler,
      executionOrder: 3,
      dependsOn: ['WorkspaceUsers'],
      isStreamable: true, // Messages are streamed per user
      streamDiscovery: 'api', // Discover streams from API (fetches users)
    },
    {
      modelType: 'WorkspaceGmailMessageBodies',
      handler: workspaceGmailMessageBodiesHandler,
      executionOrder: 4,
      isStreamable: true, // Body hydration is streamed per gmail_account_email from target table
      streamDiscovery: 'api', // discoverStreams reads distinct accounts from dependency target table
    },
    {
      modelType: 'WorkspaceDrives',
      handler: workspaceDrivesHandler,
      executionOrder: 5,
      isStreamable: false, // Tens of drives at most — one pass, with membership
    },
    {
      modelType: 'WorkspaceDriveFiles',
      handler: workspaceDriveFilesHandler,
      executionOrder: 6,
      dependsOn: ['WorkspaceUsers'],
      isStreamable: true, // One stream per user, plus one per shared drive
      streamDiscovery: 'api', // discoverStreams reads Directory users + drives.list
      // NOTE: isFullRefreshOnly is deliberately NOT set. It means "skip on every
      // incremental sync" (which silently froze the Notion source once), not
      // "always do a full crawl". This model syncs incrementally from the Drive
      // Changes API and schedules its own periodic full re-list from inside the
      // handler — see the handler header for why it can't use a modifiedTime
      // cursor, and how deletions are detected.
    },
    {
      // The label REGISTRY (id → name), one row per label per mailbox. The
      // label→message relationships already arrive with the messages
      // (`labelIds` on every record → gmail_messages.label_ids /
      // all_label_ids); this is the mapping that turns an opaque
      // `Label_4107459528961710612` into "receipt".
      //
      // Full refresh on every run: users.labels.list is unpaginated, has no
      // incremental form, costs 1 quota unit, and a mailbox has tens of labels.
      // `isFullRefreshOnly` is NOT set, for the same reason spelled out above —
      // it would skip the model on incremental syncs, freezing the registry.
      //
      // Needs no new domain-wide-delegation scope: gmail.readonly, already
      // granted for messages, covers users.labels.list.
      modelType: 'WorkspaceGmailLabels',
      handler: workspaceGmailLabelsHandler,
      executionOrder: 7,
      isStreamable: true, // One stream per mailbox, like the messages model
      streamDiscovery: 'api', // Delegates to WorkspaceGmailMessages' discovery
    },
  ],
}
