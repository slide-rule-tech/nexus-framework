
/**
 * Google Sheets source: one streamable model, one stream per selected tab.
 *
 * Deliberately a single model rather than Tiller's model-per-tab. Tiller knows
 * its four tabs at build time; here the tabs come from whatever someone picked
 * in the integration page, so they can only be streams.
 */

import type { SourceConfig } from '../types'
import {
  GOOGLE_SHEET_TABS_MODEL,
  googleSheetTabsHandler,
} from './models/tabs/handler'

export const googleSheetsSourceConfig: SourceConfig = {
  sourceType: 'google-sheet',
  models: [
    {
      modelType: GOOGLE_SHEET_TABS_MODEL,
      handler: googleSheetTabsHandler,
      executionOrder: 1,
      isStreamable: true,
      streamDiscovery: 'api',
    },
  ],
}
