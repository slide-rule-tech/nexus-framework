
/**
 * Google Sheets access for the generic Sheets source, through the Nango proxy.
 *
 * One source row = one spreadsheet; its tabs are the streams. Everything here
 * names the spreadsheet on every call, which is what makes a single Google
 * grant safe to point at many workbooks (see googleSheetsDiscovery.ts for the
 * longer version of that argument).
 */

import { makeNangoProxyRequest } from '../../nango/nangoAuth'
import { resolveSourceConfig } from '../resolveSourceConfig'
import type { SyncConfig } from '../types'
import {
  parseGoogleSheetConfig,
  type GoogleSheetSourceConfig,
} from './configSchema'

/** Nango's `google-sheet` provider proxies to https://sheets.googleapis.com. */
const DEFAULT_API_BASE_PATH = '/v4'

export interface GoogleSheetSettings {
  config: GoogleSheetSourceConfig
  spreadsheetId: string
  apiBasePath: string
}

export function resolveGoogleSheetSettings({
  syncConfig,
}: {
  syncConfig: SyncConfig
}): GoogleSheetSettings {
  const raw = resolveSourceConfig({
    sourceConfig: syncConfig.source.config ?? {},
  })

  // The same validator the UI and the create mutation use, so a config that
  // was hand-edited into the sources row fails here with the same message
  // rather than halfway through a crawl.
  const config = parseGoogleSheetConfig({ config: JSON.stringify(raw) })

  return {
    config,
    spreadsheetId: config.spreadsheetId,
    apiBasePath:
      typeof raw.apiBasePath === 'string' && raw.apiBasePath
        ? raw.apiBasePath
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
  settings: GoogleSheetSettings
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

export interface SheetTab {
  sheetId: number
  title: string
}

/**
 * Every tab in the workbook, by id and current title.
 *
 * Without a fields mask this returns the entire grid — megabytes of cell data
 * for a question about tab names.
 */
export async function listTabs({
  syncConfig,
  settings,
}: {
  syncConfig: SyncConfig
  settings: GoogleSheetSettings
}): Promise<SheetTab[]> {
  const response = await sheetsGet({
    syncConfig,
    settings,
    path: '',
    params: { fields: 'sheets.properties(sheetId,title)' },
  })

  return (response?.sheets ?? [])
    .map((sheet: any) => sheet?.properties)
    .filter((props: any) => props && typeof props.title === 'string')
    .map((props: any) => ({
      sheetId: Number(props.sheetId ?? 0),
      title: String(props.title),
    }))
}

/** Per column index, the `numberFormat.type`s seen in the sampled cells. */
export type ColumnFormats = Array<string[] | undefined>

/**
 * Sample the cell formats under each tab's header row.
 *
 * This is how a generic source knows a column holds dates. Values are read
 * UNFORMATTED (so money stays numeric rather than arriving as "-$4.54"), which
 * makes every date a bare serial; the serial is only safe to convert back if
 * we know the column is a date, and the spreadsheet already knows. Tiller had
 * to guess from the column NAME, which is fine for four known tabs and not for
 * an arbitrary sheet — a column called `closed` would land as 45123.
 *
 * One request covers every tab: `ranges` repeats, and the fields mask keeps it
 * to format types only.
 */
export async function fetchColumnFormats({
  syncConfig,
  settings,
  tabs,
  sampleRows = 3,
}: {
  syncConfig: SyncConfig
  settings: GoogleSheetSettings
  tabs: Array<{ sheetId: number; title: string; headerRow: number }>
  sampleRows?: number
}): Promise<Map<number, ColumnFormats>> {
  const byTab = new Map<number, ColumnFormats>()
  if (tabs.length === 0) return byTab

  const ranges = tabs.map((tab) => {
    const start = tab.headerRow + 1
    return `'${tab.title.replace(/'/g, "''")}'!${start}:${start + sampleRows - 1}`
  })

  const response = await sheetsGet({
    syncConfig,
    settings,
    path: '',
    params: {
      ranges,
      includeGridData: true,
      fields:
        'sheets.properties.sheetId,sheets.data.rowData.values.effectiveFormat.numberFormat.type',
    },
  })

  for (const sheet of response?.sheets ?? []) {
    const sheetId = Number(sheet?.properties?.sheetId ?? NaN)
    if (!Number.isFinite(sheetId)) continue

    const formats: ColumnFormats = []
    for (const data of sheet?.data ?? []) {
      for (const row of data?.rowData ?? []) {
        const values = row?.values ?? []
        values.forEach((cell: any, index: number) => {
          const type = cell?.effectiveFormat?.numberFormat?.type
          if (typeof type !== 'string') return
          if (!formats[index]) formats[index] = []
          if (!formats[index]!.includes(type)) formats[index]!.push(type)
        })
      }
    }
    byTab.set(sheetId, formats)
  }

  return byTab
}

/**
 * Read a row range from a tab.
 *
 * UNFORMATTED_VALUE keeps money numeric (FORMATTED_VALUE would hand us
 * "-$4.54"); the cost is that dates arrive as serials, which `sheet.ts`
 * converts back for the columns `fetchColumnFormats` identified.
 */
export async function fetchRowRange({
  syncConfig,
  settings,
  range,
}: {
  syncConfig: SyncConfig
  settings: GoogleSheetSettings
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
