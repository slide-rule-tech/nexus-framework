// Argument checking for org MCP capabilities.
//
// A capability's arguments arrive through one of the fixed dispatcher tools
// (`read` / `edit` / `draft` / `write`) as an untyped `args` object, so nothing on the
// MCP wire has checked them. This checks them against the capability's JSON
// Schema — the same schema `guide` shows the model — before anything runs, and
// returns errors that name the field, so the model can correct itself.
//
// The schema is the one the gateway already derives from a tool's Convex
// validators (`convexValidatorToJsonSchema`), so this only needs the subset that
// converter emits: type, properties / required / additionalProperties, items,
// anyOf, const, and `{}` for v.any().
//
// STRINGS FOR SCALARS: MCP clients
// routinely send `"45"` for 45 and `"true"` for true, and claude.ai serialises
// an object-typed argument to a JSON string. Those are the caller being
// imprecise about a value it named correctly, so a string that unambiguously
// denotes the declared type is coerced; anything else is still an error.

export type JsonSchema = {
  type?: string | string[]
  properties?: Record<string, JsonSchema>
  required?: string[]
  additionalProperties?: boolean | JsonSchema
  items?: JsonSchema
  anyOf?: JsonSchema[]
  const?: unknown
  [key: string]: unknown
}

export type ArgCheckResult =
  { ok: true; value: Record<string, unknown> } | { ok: false; errors: string[] }

function numberFromString(raw: string): number | undefined {
  const trimmed = raw.trim()
  if (trimmed === '') return undefined
  const n = Number(trimmed)
  return Number.isFinite(n) ? n : undefined
}

function booleanFromString(raw: string): boolean | undefined {
  const t = raw.trim().toLowerCase()
  if (t === 'true') return true
  if (t === 'false') return false
  return undefined
}

function jsonFromString(raw: string): unknown {
  const t = raw.trim()
  if (!t.startsWith('{') && !t.startsWith('[')) return undefined
  try {
    return JSON.parse(t)
  } catch {
    return undefined
  }
}

function describe(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

function label(path: string): string {
  return path ? `\`${path}\`` : 'args'
}

type Checked = { ok: true; value: unknown } | { ok: false; errors: string[] }

function checkType(
  type: string,
  schema: JsonSchema,
  value: unknown,
  path: string,
): Checked {
  switch (type) {
    case 'string':
      return typeof value === 'string'
        ? { ok: true, value }
        : {
            ok: false,
            errors: [
              `${label(path)}: expected a string, got ${describe(value)}`,
            ],
          }
    case 'number':
    case 'integer': {
      let n = value
      if (typeof n === 'string') n = numberFromString(n) ?? n
      if (typeof n !== 'number' || !Number.isFinite(n)) {
        return {
          ok: false,
          errors: [`${label(path)}: expected a number, got ${describe(value)}`],
        }
      }
      if (type === 'integer' && !Number.isInteger(n)) {
        return {
          ok: false,
          errors: [`${label(path)}: expected a whole number`],
        }
      }
      return { ok: true, value: n }
    }
    case 'boolean': {
      let b = value
      if (typeof b === 'string') b = booleanFromString(b) ?? b
      return typeof b === 'boolean'
        ? { ok: true, value: b }
        : {
            ok: false,
            errors: [
              `${label(path)}: expected true or false, got ${describe(value)}`,
            ],
          }
    }
    case 'null':
      return value === null
        ? { ok: true, value }
        : {
            ok: false,
            errors: [`${label(path)}: expected null, got ${describe(value)}`],
          }
    case 'array': {
      let arr = value
      if (typeof arr === 'string') arr = jsonFromString(arr) ?? arr
      if (!Array.isArray(arr)) {
        return {
          ok: false,
          errors: [`${label(path)}: expected an array, got ${describe(value)}`],
        }
      }
      if (!schema.items) return { ok: true, value: arr }
      const out: unknown[] = []
      const errors: string[] = []
      arr.forEach((el, i) => {
        const r = checkValue(schema.items as JsonSchema, el, `${path}[${i}]`)
        if (r.ok) out.push(r.value)
        else errors.push(...r.errors)
      })
      return errors.length ? { ok: false, errors } : { ok: true, value: out }
    }
    case 'object': {
      let obj = value
      if (typeof obj === 'string') obj = jsonFromString(obj) ?? obj
      if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) {
        return {
          ok: false,
          errors: [
            `${label(path)}: expected an object, got ${describe(value)}`,
          ],
        }
      }
      return checkObject(schema, obj as Record<string, unknown>, path)
    }
    default:
      // A type this checker does not know: let it through rather than refuse a
      // valid call. The target function's own Convex validator still runs.
      return { ok: true, value }
  }
}

function checkObject(
  schema: JsonSchema,
  obj: Record<string, unknown>,
  path: string,
): Checked {
  const props = schema.properties ?? {}
  const required = new Set(schema.required ?? [])
  const extra = schema.additionalProperties
  const out: Record<string, unknown> = {}
  const errors: string[] = []
  for (const key of required) {
    if (obj[key] === undefined) {
      errors.push(`${label(path ? `${path}.${key}` : key)}: required`)
    }
  }
  for (const [key, raw] of Object.entries(obj)) {
    const childPath = path ? `${path}.${key}` : key
    // An explicit null for an optional field means "not given" to most
    // clients; drop it unless the schema actually allows null.
    const propSchema = props[key]
    if (propSchema) {
      if (raw === undefined) continue
      if (raw === null && !required.has(key) && !allowsNull(propSchema))
        continue
      const r = checkValue(propSchema, raw, childPath)
      if (r.ok) out[key] = r.value
      else errors.push(...r.errors)
    } else if (extra === false || extra === undefined) {
      const known = Object.keys(props)
      errors.push(
        `${label(childPath)}: unknown argument` +
          (known.length ? ` (expected one of: ${known.join(', ')})` : ''),
      )
    } else if (extra === true) {
      out[key] = raw
    } else {
      const r = checkValue(extra, raw, childPath)
      if (r.ok) out[key] = r.value
      else errors.push(...r.errors)
    }
  }
  return errors.length ? { ok: false, errors } : { ok: true, value: out }
}

function allowsNull(schema: JsonSchema): boolean {
  if (schema.type === 'null') return true
  if (Array.isArray(schema.type) && schema.type.includes('null')) return true
  return (schema.anyOf ?? []).some(allowsNull)
}

function checkValue(schema: JsonSchema, value: unknown, path: string): Checked {
  if ('const' in schema) {
    return value === schema.const
      ? { ok: true, value }
      : {
          ok: false,
          errors: [`${label(path)}: expected ${JSON.stringify(schema.const)}`],
        }
  }
  if (schema.anyOf) {
    const allErrors: string[] = []
    for (const member of schema.anyOf) {
      const r = checkValue(member, value, path)
      if (r.ok) return r
      allErrors.push(...r.errors)
    }
    const consts = schema.anyOf
      .filter((m) => 'const' in m)
      .map((m) => JSON.stringify(m.const))
    if (consts.length === schema.anyOf.length) {
      return {
        ok: false,
        errors: [`${label(path)}: expected one of ${consts.join(', ')}`],
      }
    }
    return {
      ok: false,
      errors: [allErrors[0] ?? `${label(path)}: no allowed shape matched`],
    }
  }
  if (schema.type === undefined) return { ok: true, value } // {} = any
  const types = Array.isArray(schema.type) ? schema.type : [schema.type]
  let first: Checked | undefined
  for (const t of types) {
    const r = checkType(t, schema, value, path)
    if (r.ok) return r
    first ??= r
  }
  return first as Checked
}

/**
 * Check a capability's arguments against its object schema. `args` may arrive
 * as a JSON string (the claude.ai serialisation); an absent `args` is `{}`.
 */
export function checkArgs(schema: JsonSchema, args: unknown): ArgCheckResult {
  let input: unknown = args ?? {}
  if (typeof input === 'string') {
    const trimmed = input.trim()
    if (trimmed === '') input = {}
    else {
      const parsed = jsonFromString(trimmed)
      if (parsed === undefined) {
        return { ok: false, errors: ['args: must be a JSON object'] }
      }
      input = parsed
    }
  }
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return {
      ok: false,
      errors: [`args: expected an object, got ${describe(input)}`],
    }
  }
  const r = checkObject(schema, input as Record<string, unknown>, '')
  return r.ok
    ? { ok: true, value: r.value as Record<string, unknown> }
    : { ok: false, errors: r.errors }
}
