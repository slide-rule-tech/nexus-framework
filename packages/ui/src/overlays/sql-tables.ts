/**
 * The tables a statement reads, for the query inspector's chips: every name
 * after FROM or JOIN that is not a subquery and not one of the statement's
 * own CTEs, colored by the kind of table it is.
 */
export type TableCategory = 'core' | 'metadata' | 'source' | 'normalized' | 'unknown'

export function extractTables(sql: string): Array<{ name: string; category: TableCategory }> {
  const ctes = new Set<string>()
  for (const m of sql.matchAll(/\b([a-zA-Z_][a-zA-Z0-9_]*)\s+as\s*\(/gi)) ctes.add(m[1].toLowerCase())
  const seen = new Set<string>()
  const tables: Array<{ name: string; category: TableCategory }> = []
  for (const m of sql.matchAll(/\b(?:from|join)\s+([a-zA-Z_][a-zA-Z0-9_.]*)\s*(\()?/gi)) {
    if (m[2] === '(') continue
    const name = m[1].toLowerCase()
    if (ctes.has(name) || seen.has(name) || name.startsWith('information_schema')) continue
    seen.add(name)
    tables.push({ name, category: classifyTable(name) })
  }
  return tables
}

export function classifyTable(name: string): TableCategory {
  const bare = name.split('.').pop() ?? name
  if (bare.startsWith('nexus_')) return bare.endsWith('_metadata') ? 'metadata' : 'core'
  if (bare.includes('event')) return 'source'
  if (bare.includes('_')) return 'normalized'
  return 'unknown'
}

export const tableCategoryStyles: Record<TableCategory, string> = {
  core: 'bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-400',
  metadata: 'bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-400',
  source: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400',
  normalized: 'bg-pink-100 text-pink-700 dark:bg-pink-900/30 dark:text-pink-400',
  unknown: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400',
}
