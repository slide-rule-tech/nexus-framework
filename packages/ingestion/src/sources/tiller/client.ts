
/**
 * Google Sheets access for the Tiller source, through the Nango proxy.
 *
 * Tiller has no API of its own: it writes into a Google Sheet that it owns and
 * refreshes, and the sheet is the only published surface. So this source is a
 * Sheets reader that happens to know Tiller's tab layout — deliberately NOT a
 * generic "Google Sheets" source, because the incremental story (watermark on
 * `Date Added`, lookback for rewritten rows) is specific to how Tiller
 * maintains those tabs.
 */

import { makeNangoProxyRequest } from '../../nango/nangoAuth'
import { resolveSourceConfig } from '../resolveSourceConfig'
import type { SyncConfig } from '../types'

/** Nango's `google-sheet` provider proxies to https://sheets.googleapis.com. */
const DEFAULT_API_BASE_PATH = '/v4'

/**
 * How far back of already-watermarked data to re-read. Tiller edits rows in
 * place well after it first writes them — recategorization, a pending charge
 * settling to its final amount — so a bare watermark would permanently keep
 * the first version. 30 days covers Tiller's own re-sync window with room to
 * spare; the cost is re-landing a few hundred rows a night, which dbt dedupes.
 */
const DEFAULT_LOOKBACK_DAYS = 30

export interface TillerSettings {
  spreadsheetId: string
  lookbackDays: number
  /** Overrides the engine's page size when set. */
  pageSize: number | null
  apiBasePath: string
}

export function resolveTillerSettings({
  syncConfig,
}: {
  syncConfig: SyncConfig
}): TillerSettings {
  const config = resolveSourceConfig({
    sourceConfig: syncConfig.source.config ?? {},
  })

  const spreadsheetId = config.spreadsheetId
  if (typeof spreadsheetId !== 'string' || spreadsheetId.trim() === '') {
    throw new Error(
      'Tiller source requires sourceConfig JSON with a spreadsheetId ' +
        '(the id in the sheet URL, e.g. {"spreadsheetId":"1AbC…"}).',
    )
  }

  const lookbackDays = Number(config.lookbackDays)
  const pageSize = Number(config.pageSize)

  return {
    spreadsheetId: spreadsheetId.trim(),
    lookbackDays:
      Number.isFinite(lookbackDays) && lookbackDays >= 0
        ? lookbackDays
        : DEFAULT_LOOKBACK_DAYS,
    pageSize: Number.isFinite(pageSize) && pageSize > 0 ? pageSize : null,
    apiBasePath:
      typeof config.apiBasePath === 'string' && config.apiBasePath
        ? config.apiBasePath
        : DEFAULT_API_BASE_PATH,
  }
}

function requireNangoAuth({ syncConfig }: { syncConfig: SyncConfig }) {
  const secretKey = process.env.NANGO_SECRET_KEY
  const nangoConnection = syncConfig.source.nangoConnection

  if (
    !nangoConnection?.nangoProviderConnectionId ||
    !nangoConnection?.providerConfigKey ||
    !secretKey
  ) {
    throw new Error(
      'Missing required metadata: nangoProviderConnectionId, providerConfigKey, secretKey',
    )
  }

  return {
    connectionId: nangoConnection.nangoProviderConnectionId,
    providerConfigKey: nangoConnection.providerConfigKey,
    secretKey,
  }
}

async function sheetsGet({
  syncConfig,
  settings,
  path,
  params,
}: {
  syncConfig: SyncConfig
  settings: TillerSettings
  path: string
  params?: Record<string, any>
}): Promise<any> {
  const { connectionId, providerConfigKey, secretKey } = requireNangoAuth({
    syncConfig,
  })

  return await makeNangoProxyRequest({
    connectionId,
    providerConfigKey,
    endpoint: `${settings.apiBasePath}/spreadsheets/${encodeURIComponent(
      settings.spreadsheetId,
    )}${path}`,
    params,
    secretKey,
  })
}

/**
 * The tab titles in the spreadsheet, in sheet order.
 */
export async function listTabTitles({
  syncConfig,
  settings,
}: {
  syncConfig: SyncConfig
  settings: TillerSettings
}): Promise<string[]> {
  const response = await sheetsGet({
    syncConfig,
    settings,
    path: '',
    // Without a fields mask this returns the entire grid — megabytes of cell
    // data for a question about tab names.
    params: { fields: 'sheets.properties.title' },
  })

  return (response?.sheets ?? [])
    .map((sheet: any) => sheet?.properties?.title)
    .filter((title: unknown): title is string => typeof title === 'string')
}

/**
 * Find the tab a model reads, matching case- and space-insensitively against
 * the candidate names.
 *
 * Resolved by lookup rather than hardcoded because Tiller has renamed tabs
 * between spreadsheet generations ("Balances" → "Balance History"), and a
 * stale literal would surface as an opaque Sheets 400. On a miss the error
 * names every tab that IS there, which is the one thing that makes this
 * debuggable from a log line.
 */
export async function resolveTabTitle({
  syncConfig,
  settings,
  candidates,
}: {
  syncConfig: SyncConfig
  settings: TillerSettings
  candidates: string[]
}): Promise<string> {
  const titles = await listTabTitles({ syncConfig, settings })
  const normalize = (value: string) =>
    value.replace(/[^a-z0-9]/gi, '').toLowerCase()

  for (const candidate of candidates) {
    const match = titles.find(
      (title) => normalize(title) === normalize(candidate),
    )
    if (match) return match
  }

  throw new Error(
    `Tiller spreadsheet ${settings.spreadsheetId} has no tab matching ` +
      `${candidates.map((c) => `"${c}"`).join(' or ')}. ` +
      `Tabs present: ${titles.map((t) => `"${t}"`).join(', ') || '(none)'}.`,
  )
}

/**
 * Read a row range from a tab.
 *
 * UNFORMATTED_VALUE keeps money numeric (FORMATTED_VALUE would hand us
 * "-$4.54"); the cost is that dates arrive as serials, which `sheet.ts`
 * converts back by header name.
 */
export async function fetchRowRange({
  syncConfig,
  settings,
  range,
}: {
  syncConfig: SyncConfig
  settings: TillerSettings
  range: string
}): Promise<unknown[][]> {
  const response = await sheetsGet({
    syncConfig,
    settings,
    path: `/values/${encodeURIComponent(range)}`,
    params: {
      valueRenderOption: 'UNFORMATTED_VALUE',
      dateTimeRenderOption: 'SERIAL_NUMBER',
      majorDimension: 'ROWS',
    },
  })

  return response?.values ?? []
}
