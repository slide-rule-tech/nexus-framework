
// Gmail source configuration

import { SourceConfig } from '../types'
import { gmailMessagesHandler } from './models/messages/handler'
import { gmailMessageBodiesHandler } from './models/bodies/handler'
import { gmailLabelsHandler } from './models/labels/handler'

/**
 * Gmail source configuration
 * Defines the models and their execution order for Gmail sync
 */
export const gmailSourceConfig: SourceConfig = {
  sourceType: 'gmail',
  models: [
    {
      modelType: 'GmailMessages',
      handler: gmailMessagesHandler,
      executionOrder: 1,
      // One stream, but a DISCOVERED one: the handler asks the Gmail API
      // whose mailbox the connection authorized and names the stream after
      // that address. It is not a performance choice — it is the only way
      // the landed rows carry `_stream_id` / `_account`, which the dbt
      // per-account models key on. See discoverStreams for the full why.
      //
      // Flipping this from `false` changes an existing source's stream
      // identity from `default` to the mailbox address, so its saved cursor
      // no longer matches and the next run re-syncs bounded by the source's
      // lookback config. One-time and self-healing; the alternative is
      // leaving every row unattributed.
      isStreamable: true,
      streamDiscovery: 'api',
    },
    {
      // Bodies are a SEPARATE pass, not a richer version of the first: a
      // ModelHandler declares one tableName, and these land in
      // gmail_message_contents while messages land in gmail_messages.
      //
      // Gated on source.config.gmailBodies — the handler throws without it.
      // That is deliberate: messages may be whole-mailbox, but an unbounded
      // `format=full` pull over a personal mailbox's history must never
      // happen by default.
      modelType: 'GmailMessageBodies',
      handler: gmailMessageBodiesHandler,
      executionOrder: 2,
      isStreamable: true,
      streamDiscovery: 'api',
    },
    {
      // The label REGISTRY (id → name). The label→message relationships are
      // already carried by GmailMessages: each message record has `labelIds`,
      // which dbt lifts into gmail_messages.label_ids / all_label_ids. Without
      // this model the warehouse can only name a label by its opaque id.
      //
      // Full refresh on every run, one unpaginated request, 1 quota unit — so
      // unlike bodies it needs no config gate and no bounded window. Note
      // `isFullRefreshOnly` is NOT set: that flag means "skip on incremental
      // syncs", and the registry should refresh every time.
      modelType: 'GmailLabels',
      handler: gmailLabelsHandler,
      executionOrder: 3,
      isStreamable: true,
      streamDiscovery: 'api',
    },
  ],
}
