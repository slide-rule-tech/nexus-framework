
import type { SourceConfig } from '../types'
import {
  tillerAccountsHandler,
  tillerBalanceHistoryHandler,
  tillerCategoriesHandler,
  tillerTransactionsHandler,
} from './models/tabs/handler'

/**
 * Tiller — the household finance feed, read out of the Google Sheet Tiller
 * maintains (it publishes no API of its own).
 *
 * Reference tabs sync first so a transaction's account and category ids
 * resolve against rows that are already landed.
 */
export const tillerSourceConfig: SourceConfig = {
  sourceType: 'tiller',
  models: [
    {
      modelType: 'TillerAccounts',
      handler: tillerAccountsHandler,
      executionOrder: 1,
      isStreamable: false,
    },
    {
      modelType: 'TillerCategories',
      handler: tillerCategoriesHandler,
      executionOrder: 2,
      isStreamable: false,
    },
    {
      modelType: 'TillerTransactions',
      handler: tillerTransactionsHandler,
      executionOrder: 3,
      isStreamable: false,
    },
    {
      modelType: 'TillerBalanceHistory',
      handler: tillerBalanceHistoryHandler,
      executionOrder: 4,
      isStreamable: false,
    },
  ],
}
