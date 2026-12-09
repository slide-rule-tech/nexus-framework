import { describe, expect, it } from 'vitest'

import { inlineValues, prepare, StatementError } from './statement'
import { distinctStatement, tableStatements } from './table'

const BASE = `select id, name, kind, balance from things where true [[ and kind = :kind ]]`

describe('tableStatements', () => {
  it('wraps the statement and keeps its own slots', () => {
    const t = tableStatements(BASE, { kind: 'a' }, {})
    const p = prepare(t.rows, t.values)
    expect(p.sql).toContain('kind = @kind')
    expect(p.sql).toMatch(/^select \* from \(\nselect id/)
    expect(p.parameters).toEqual({ kind: 'a' })
  })

  it('binds the search term instead of writing it into the SQL', () => {
    const term = "x' or 1=1 --"
    const t = tableStatements(BASE, {}, { search: { term, columns: ['name', 'kind'] } })
    const p = prepare(t.rows, t.values)
    expect(p.sql).not.toContain('1=1')
    expect(p.sql).toContain(
      `(cast(nexus_rows.name as text) ilike @nexus_search or cast(nexus_rows.kind as text) ilike @nexus_search)`,
    )
    expect(p.parameters.nexus_search).toBe(`%${term}%`)
  })

  it('escapes LIKE wildcards in the term', () => {
    const t = tableStatements(BASE, {}, { search: { term: '50%_off\\', columns: ['name'] } })
    expect(t.values.nexus_search).toBe('%50\\%\\_off\\\\%')
  })

  it('ignores a blank search', () => {
    const t = tableStatements(BASE, {}, { search: { term: '  ', columns: ['name'] } })
    expect(t.rows).not.toContain('nexus_search')
    expect(t.values).toEqual({})
  })

  it('turns list filters into array comparisons and drops empty ones', () => {
    const t = tableStatements(
      BASE,
      {},
      {
        filters: [
          { column: 'kind', op: 'in', value: ['a', 'b'] },
          { column: 'name', op: 'not_in', value: ['z'] },
          { column: 'id', op: 'in', value: [] },
        ],
      },
    )
    const p = prepare(t.rows, t.values)
    expect(p.sql).toContain('nexus_rows.kind = any(@nexus_filter_0)')
    expect(p.sql).toContain('(nexus_rows.name is null or nexus_rows.name <> all(@nexus_filter_1))')
    expect(p.sql).not.toContain('nexus_filter_2')
    expect(p.parameters).toEqual({ nexus_filter_0: ['a', 'b'], nexus_filter_1: ['z'] })
  })

  it('compares, and treats eq null as is null', () => {
    const t = tableStatements(
      BASE,
      {},
      {
        filters: [
          { column: 'balance', op: 'gte', value: 10 },
          { column: 'name', op: 'eq', value: null },
          { column: 'kind', op: 'empty' },
        ],
      },
    )
    const p = prepare(t.rows, t.values)
    expect(p.sql).toContain('nexus_rows.balance >= @nexus_filter_0')
    expect(p.sql).toContain('nexus_rows.name is null')
    expect(p.sql).toContain(`(nexus_rows.kind is null or cast(nexus_rows.kind as text) = '')`)
    expect(p.parameters).toEqual({ nexus_filter_0: 10 })
  })

  it('sorts and pages; count and all carry the filter but not the page', () => {
    const t = tableStatements(
      BASE,
      {},
      {
        filters: [{ column: 'kind', op: 'eq', value: 'a' }],
        sorts: [
          { column: 'balance', direction: 'desc' },
          { column: 'name', direction: 'asc' },
        ],
        page: { index: 2, size: 50 },
      },
    )
    expect(t.rows).toMatch(
      /order by nexus_rows\.balance desc nulls last, nexus_rows\.name asc nulls first\nlimit 50 offset 100$/,
    )
    expect(t.count).toMatch(/^select cast\(count\(\*\) as integer\) as total from/)
    expect(t.count).toContain('= :nexus_filter_0')
    expect(t.count).not.toContain('order by')
    expect(t.all).toContain('order by')
    expect(t.all).not.toContain('limit')
  })

  it('quotes a column name that is not plain, so it cannot break out', () => {
    const t = tableStatements(BASE, {}, { sorts: [{ column: 'x" desc; drop table things; --', direction: 'asc' }] })
    expect(t.rows).toContain('nexus_rows."x"" desc; drop table things; --" asc')
    const mixed = tableStatements(BASE, {}, { sorts: [{ column: 'Total', direction: 'asc' }] })
    expect(mixed.rows).toContain('nexus_rows."Total" asc')
  })

  it('keeps a trailing comment in the statement from swallowing the wrap', () => {
    const t = tableStatements(`select 1 as a -- note`, {}, { page: { index: 0, size: 10 } })
    expect(prepare(t.rows, t.values).sql).toBe('select * from (\nselect 1 as a -- note\n) as nexus_rows\nlimit 10 offset 0')
  })

  it('refuses a page statement that uses the reserved slot prefix', () => {
    expect(() => tableStatements('select :nexus_x', { nexus_x: 1 }, {})).toThrow(StatementError)
  })

  it('refuses a bad page', () => {
    expect(() => tableStatements(BASE, {}, { page: { index: -1, size: 10 } })).toThrow(StatementError)
    expect(() => tableStatements(BASE, {}, { page: { index: 0, size: 1.5 } })).toThrow(StatementError)
  })
})

describe('inlineValues', () => {
  it('writes values as literals for reading', () => {
    expect(
      inlineValues(`select * from t where a = :a and b in (:bs) [[ and c = :c ]] and d = :d`, {
        a: "it's",
        bs: ['x', 2],
        d: null,
      }),
    ).toBe(`select * from t where a = 'it''s' and b = any(array['x', 2])  and d = null`)
  })
})

describe('review fixes', () => {
  it('keeps rows with no value under neq', () => {
    const t = tableStatements(BASE, {}, { filters: [{ column: 'kind', op: 'neq', value: 'a' }] })
    expect(prepare(t.rows, t.values).sql).toContain('(nexus_rows.kind is null or nexus_rows.kind <> @nexus_filter_0)')
  })

  it('reads a column named not as a column, not the keyword', () => {
    const t = tableStatements(BASE, {}, { filters: [{ column: 'not', op: 'in', value: ['x'] }] })
    expect(prepare(t.rows, t.values).sql).toContain('nexus_rows.not = any(@nexus_filter_0)')
    const n = tableStatements(BASE, {}, { filters: [{ column: 'not', op: 'not_in', value: ['x'] }] })
    expect(prepare(n.rows, n.values).sql).toContain('nexus_rows.not is null or nexus_rows.not <> all(@nexus_filter_0)')
  })
})

describe('distinctStatement', () => {
  it('reads one column of the statement, without nulls, in order', () => {
    const sql = distinctStatement('select * from t where t.x = :x;', 'category')
    expect(sql).toBe(
      'select distinct cast(nexus_rows.category as text) as value from (\nselect * from t where t.x = :x\n) as nexus_rows\nwhere nexus_rows.category is not null\norder by 1\nlimit 200',
    )
    expect(prepare(sql, { x: 1 }).sql).toContain('t.x = @x')
  })
  it('quotes an odd column name and checks the limit', () => {
    expect(distinctStatement('select 1', 'Total "x"')).toContain('nexus_rows."Total ""x"""')
    expect(() => distinctStatement('select 1', 'c', 0)).toThrow()
  })
})

describe('search clause', () => {
  it("uses the page's own predicate, with the trimmed term bound to :nexus_term", () => {
    const t = tableStatements('select * from orders', {}, {
      search: { term: '  $12.50 ', columns: ['customer'], clause: 'strpos(lower(customer), lower(:nexus_term)) > 0' },
    })
    expect(t.count).toContain('(strpos(lower(customer), lower(:nexus_term)) > 0)')
    expect(t.count).not.toContain('ilike')
    expect(t.values.nexus_term).toBe('$12.50')
    const p = prepare(t.count, t.values)
    expect(p.parameters.nexus_term).toBe('$12.50')
    expect(p.sql).not.toContain('12.50')
  })

  it('drops the clause for a blank term', () => {
    const t = tableStatements('select * from orders', {}, { search: { term: '  ', clause: 'x = :nexus_term' } })
    expect(t.count).not.toContain('nexus_term')
    expect(t.values.nexus_term).toBeUndefined()
  })
})
