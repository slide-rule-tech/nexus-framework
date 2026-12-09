/**
 * Statements with named slots and optional clauses.
 *
 * A page writes a fixed SQL string and hands its changing values over
 * separately:
 *
 *   select count(*) as value
 *   from ledger
 *   where posted_on >= :from
 *   [[ and category in (:categories) ]]
 *
 * - `:name` is a slot. It always becomes a bound parameter, never text spliced
 *   into the statement, so no value can change what the statement does.
 * - `[[ … ]]` is an optional clause. It is kept when every slot inside it has
 *   a value, and dropped when any of them is empty (missing, null, an empty
 *   string or an empty list). A clause cannot hold another clause.
 * - `x in (:list)` with a list value becomes `x = any(@list)`, and
 *   `x not in (:list)` becomes `x <> all(@list)`, because a list binds as one
 *   Postgres array, not as many values.
 *
 * Slots are recognized only in SQL text: never inside a string literal, a
 * quoted identifier, a dollar-quoted string or a comment, and never in a
 * `::type` cast. Two known blind spots: an array slice written with a name
 * (`arr[a:b]`) reads `:b` as a slot, and `]]` inside SQL closes a clause.
 *
 * The output names each parameter `@name`, the named-parameter form of the
 * warehouse contract (`executeQuery({ query, parameters })` in
 * `@nexus/warehouse`, which rewrites them to `$1…$n`). Postgres only.
 */

/** One value a slot can take. A list binds as a Postgres array. */
export type SlotValue =
  | string
  | number
  | boolean
  | null
  | ReadonlyArray<string | number | boolean>

/** The values for a statement's slots, by name. Unused names are ignored. */
export type SlotValues = Readonly<Record<string, SlotValue | undefined>>

export type PreparedStatement = {
  /** The statement with slots as `@name` and optional clauses resolved. */
  sql: string
  /** One entry per slot the statement uses, after optional clauses. */
  parameters: Record<string, SlotValue>
}

export class StatementError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'StatementError'
  }
}

type Part =
  | { kind: 'text'; text: string }
  | { kind: 'slot'; name: string }
  | { kind: 'optional'; parts: Array<Part> }

const NAME = /[A-Za-z_][A-Za-z0-9_]*/y

/** Split a statement into text, slots and optional clauses. */
export function parseStatement(statement: string): Array<Part> {
  const top: Array<Part> = []
  let current = top
  let text = ''
  let i = 0
  const n = statement.length

  const flush = () => {
    if (text) current.push({ kind: 'text', text })
    text = ''
  }
  // Copy a span that can hold no slot (a literal or a comment) as text.
  const copyUntil = (end: number) => {
    text += statement.slice(i, end)
    i = end
  }

  while (i < n) {
    const c = statement[i]
    const next = statement[i + 1]

    if (c === "'" || c === '"') {
      // '…' with '' as an escaped quote; "…" with "" likewise.
      let j = i + 1
      while (j < n) {
        if (statement[j] === c) {
          if (statement[j + 1] === c) j += 2
          else break
        } else j++
      }
      if (j >= n) throw new StatementError(`Unclosed ${c} quote`)
      copyUntil(j + 1)
      continue
    }
    if (c === '-' && next === '-') {
      const end = statement.indexOf('\n', i)
      copyUntil(end === -1 ? n : end)
      continue
    }
    if (c === '/' && next === '*') {
      const end = statement.indexOf('*/', i + 2)
      if (end === -1) throw new StatementError('Unclosed /* comment')
      copyUntil(end + 2)
      continue
    }
    if (c === '$') {
      const tag = /\$([A-Za-z_][A-Za-z0-9_]*)?\$/y
      tag.lastIndex = i
      const m = tag.exec(statement)
      if (m) {
        const end = statement.indexOf(m[0], i + m[0].length)
        if (end === -1) throw new StatementError(`Unclosed ${m[0]} string`)
        copyUntil(end + m[0].length)
        continue
      }
    }
    if (c === ':' && next === ':') {
      copyUntil(i + 2)
      continue
    }
    if (c === ':') {
      NAME.lastIndex = i + 1
      const m = NAME.exec(statement)
      if (m) {
        flush()
        current.push({ kind: 'slot', name: m[0] })
        i += 1 + m[0].length
        continue
      }
    }
    if (c === '[' && next === '[') {
      if (current !== top) {
        throw new StatementError('An optional clause [[ … ]] cannot hold another')
      }
      flush()
      const clause: Part = { kind: 'optional', parts: [] }
      top.push(clause)
      current = clause.parts
      i += 2
      continue
    }
    if (c === ']' && next === ']') {
      if (current === top) throw new StatementError(']] with no [[ before it')
      flush()
      current = top
      i += 2
      continue
    }
    text += c
    i++
  }
  if (current !== top) throw new StatementError('[[ with no ]] after it')
  flush()
  return top
}

/** The slot names a statement uses, in first-use order. */
export function slotsOf(statement: string): Array<string> {
  const names: Array<string> = []
  const visit = (parts: Array<Part>) => {
    for (const part of parts) {
      if (part.kind === 'slot' && !names.includes(part.name)) names.push(part.name)
      else if (part.kind === 'optional') visit(part.parts)
    }
  }
  visit(parseStatement(statement))
  return names
}

/** Missing, null, an empty (or blank) string, or an empty list. */
export function isEmptyValue(value: SlotValue | undefined): boolean {
  if (value === undefined || value === null) return true
  if (typeof value === 'string') return value.trim() === ''
  if (Array.isArray(value)) return value.length === 0
  return false
}

function checkValue(name: string, value: unknown): SlotValue {
  if (value === null) return null
  const t = typeof value
  if (t === 'string' || t === 'boolean') return value as SlotValue
  if (t === 'number') {
    if (!Number.isFinite(value)) {
      throw new StatementError(`:${name} is not a finite number`)
    }
    return value as number
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const it = typeof item
      if (it !== 'string' && it !== 'number' && it !== 'boolean') {
        throw new StatementError(
          `:${name} holds a ${item === null ? 'null' : it}; a list holds strings, numbers or booleans`,
        )
      }
    }
    return value as SlotValue
  }
  throw new StatementError(
    `:${name} is a ${t}; a slot takes a string, number, boolean, null or a list`,
  )
}

// `not` only as the keyword: not a qualified column (`t.not in (`).
const IN_BEFORE = /((?<![.\w"])not\s+)?\bin\s*\(\s*$/i
const CLOSE_AFTER = /^\s*\)/

/**
 * Resolve a statement's optional clauses and turn its slots into bound
 * parameters. Throws `StatementError` when a slot outside any optional clause
 * has no value (`undefined`); a `null` there binds as SQL null.
 */
export function prepare(
  statement: string,
  values: SlotValues = {},
): PreparedStatement {
  const parameters: Record<string, SlotValue> = {}
  const sql = render(statement, values, (name, value) => {
    parameters[name] = value
    return `@${name}`
  })
  return { sql, parameters }
}

/**
 * The same statement with each value written into it as a SQL literal, for
 * reading and for pasting into a SQL console. Never run this: what runs is
 * `prepare`'s statement, with the values bound.
 */
export function inlineValues(statement: string, values: SlotValues = {}): string {
  return render(statement, values, (_name, value) => literal(value))
}

function render(
  statement: string,
  values: SlotValues,
  emit: (name: string, value: SlotValue) => string,
): string {
  const kept: Array<Part> = []
  for (const part of parseStatement(statement)) {
    if (part.kind !== 'optional') {
      kept.push(part)
      continue
    }
    const empty = part.parts.some(
      (p) => p.kind === 'slot' && isEmptyValue(values[p.name]),
    )
    if (!empty) kept.push(...part.parts)
  }

  let sql = ''
  let skipClose = false
  for (let k = 0; k < kept.length; k++) {
    const part = kept[k]
    if (part.kind === 'text') {
      sql += skipClose ? part.text.replace(CLOSE_AFTER, '') : part.text
      skipClose = false
      continue
    }
    if (part.kind !== 'slot') continue
    const { name } = part
    const raw = values[name]
    if (raw === undefined) throw new StatementError(`No value for :${name}`)
    const value = checkValue(name, raw)

    const after = kept[k + 1]
    const inList =
      Array.isArray(value) &&
      IN_BEFORE.test(sql) &&
      after?.kind === 'text' &&
      CLOSE_AFTER.test(after.text)
    if (inList) {
      const negated = Boolean(IN_BEFORE.exec(sql)?.[1])
      sql = sql.replace(IN_BEFORE, '')
      sql += negated ? `<> all(${emit(name, value)})` : `= any(${emit(name, value)})`
      skipClose = true
    } else {
      sql += emit(name, value)
    }
  }
  return sql.trim()
}

function literal(value: SlotValue): string {
  if (value === null) return 'null'
  if (typeof value === 'string') return `'${value.replace(/'/g, "''")}'`
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (value.length === 0) return "'{}'"
  return `array[${value.map((item) => literal(item)).join(', ')}]`
}
