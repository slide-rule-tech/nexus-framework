/**
 * Reject anything that isn't a single read-only SELECT/WITH statement.
 *
 * The SECOND guard on the read path: the first is the database role (reads run
 * as a role with SELECT only, `default_transaction_read_only = on` and a
 * statement timeout). Pure — no Node, no Postgres — so any runtime can import
 * it.
 *
 * Quoted spans (string literals, "quoted" identifiers, dollar-quoted strings)
 * and comments are blanked before scanning, so a query that merely CONTAINS a
 * banned word as a value, an identifier or in a comment is not refused, while
 * a real statement separator or DML keyword — by definition outside any
 * string or comment — still is.
 */
export class ReadOnlyViolation extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ReadOnlyViolation'
  }
}

export function scrubSql(sql: string): string {
  return sql.replace(
    /'(?:[^']|'')*'|"(?:[^"]|"")*"|\$([A-Za-z_]*)\$[\s\S]*?\$\1\$|--[^\n]*|\/\*[\s\S]*?\*\//g,
    ' ',
  )
}

export function assertReadOnlySql(sql: string): string {
  const trimmed = sql.trim()
  const scrubbed = scrubSql(trimmed).replace(/;\s*$/, '')
  const lower = scrubbed.toLowerCase()
  if (!/^\s*(select|with)\b/.test(lower)) {
    throw new ReadOnlyViolation('Only read-only SELECT/WITH queries are allowed')
  }
  if (scrubbed.includes(';')) {
    throw new ReadOnlyViolation('Multiple statements are not allowed')
  }
  if (
    /\b(insert|update|delete|drop|alter|create|truncate|merge|grant|revoke|call|copy)\b/.test(
      lower,
    ) ||
    /\binto\b/.test(lower)
  ) {
    throw new ReadOnlyViolation('Write / DDL keywords are not allowed')
  }
  return trimmed.replace(/;\s*$/, '')
}
