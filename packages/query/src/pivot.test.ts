import { describe, expect, it } from 'vitest'

import { bucketStart, periodSpine, pivotStatement, readPivotCells } from './pivot'
import { inlineValues, prepare, StatementError } from './statement'

const ORDERS = `select o.ordered_on, o.region, o.product, o.amount, o.order_id
from orders as o
where o.ordered_on between :from and :to
[[ and o.region in (:regions) ]];`

const WINDOW = { from: '2026-01-01', to: '2026-03-31' }

describe('periodSpine', () => {
  it('has no periods for a window that starts after "through"', () => {
    expect(periodSpine({ from: '2026-03-01', to: '2026-03-31', grain: 'month', through: '2026-02-20' })).toEqual([])
  })

  it('buckets by month, clipping the first and last period to the window', () => {
    expect(periodSpine({ from: '2026-01-15', to: '2026-03-10', grain: 'month' })).toEqual([
      { key: '2026-01-01', start: '2026-01-15', end: '2026-02-01' },
      { key: '2026-02-01', start: '2026-02-01', end: '2026-03-01' },
      { key: '2026-03-01', start: '2026-03-01', end: '2026-03-11' },
    ])
  })

  it('starts weeks on Monday by default, or on Sunday', () => {
    // 2026-01-01 is a Thursday.
    expect(bucketStart('2026-01-01', 'week')).toBe('2025-12-29')
    expect(bucketStart('2026-01-01', 'week', 0)).toBe('2025-12-28')
    const weeks = periodSpine({ from: '2026-01-01', to: '2026-01-14', grain: 'week' })
    expect(weeks.map((w) => w.key)).toEqual(['2025-12-29', '2026-01-05', '2026-01-12'])
    expect(weeks[0].start).toBe('2026-01-01')
    expect(weeks[2].end).toBe('2026-01-15')
  })

  it('has one period a day, across a month end', () => {
    expect(periodSpine({ from: '2026-01-30', to: '2026-02-02', grain: 'day' }).map((d) => d.key)).toEqual([
      '2026-01-30',
      '2026-01-31',
      '2026-02-01',
      '2026-02-02',
    ])
  })

  it('stops after "through" when it comes before the end of the window', () => {
    const months = periodSpine({ ...WINDOW, grain: 'month', through: '2026-02-10' })
    expect(months.map((m) => m.key)).toEqual(['2026-01-01', '2026-02-01'])
    expect(months[1].end).toBe('2026-02-11')
    expect(periodSpine({ ...WINDOW, grain: 'month', through: '2025-12-31' })).toEqual([])
    expect(periodSpine({ ...WINDOW, grain: 'month', through: '2027-01-01' })).toHaveLength(3)
  })

  it('refuses a date that is not YYYY-MM-DD, and a window too long for its grain', () => {
    expect(() => periodSpine({ from: "2026-01-01' or 1=1", to: '2026-01-02', grain: 'day' })).toThrow(StatementError)
    expect(() => periodSpine({ from: '2026-13-01', to: '2026-01-02', grain: 'day' })).toThrow(StatementError)
    expect(() => periodSpine({ from: '2000-01-01', to: '2026-01-01', grain: 'day' })).toThrow(/more than 2,000/)
  })
})

describe('pivotStatement', () => {
  it('prepares with an empty date axis (a window not started yet)', () => {
    const p = pivotStatement(ORDERS, { ...WINDOW }, {
      rows: { column: 'region' },
      columns: { column: 'ordered_on', type: 'date' },
      measure: { column: 'amount' },
      dates: { ...WINDOW, grain: 'month', through: '2000-01-01' },
    })
    expect(() => prepare(p.statement, p.values)).not.toThrow()
  })

  it('wraps the page statement, keeps its slots and optional clauses, and binds what it adds', () => {
    const p = pivotStatement(ORDERS, { ...WINDOW, regions: ['north'] }, {
      rows: { column: 'region' },
      columns: { column: 'ordered_on', type: 'date' },
      measure: { column: 'amount' },
      dates: { ...WINDOW, grain: 'month' },
    })
    const prepared = prepare(p.statement, p.values)
    expect(prepared.sql).toContain('o.ordered_on between @from and @to')
    expect(prepared.sql).toContain('o.region = any(@regions)')
    expect(prepared.parameters).toMatchObject({
      from: WINDOW.from,
      to: WINDOW.to,
      regions: ['north'],
      nexus_pivot_null: '(none)',
      nexus_pivot_period: ['2026-01-01', '2026-02-01', '2026-03-01'],
      nexus_pivot_period_start: ['2026-01-01', '2026-02-01', '2026-03-01'],
      nexus_pivot_period_end: ['2026-02-01', '2026-03-01', '2026-04-01'],
    })
    expect(prepared.sql).toContain('cast(@nexus_pivot_period as text[])')
    expect(prepared.sql).not.toContain('2026-02-01')
    expect(prepared.sql).toContain(
      'join spine on substr(cast(nexus_source.ordered_on as text), 1, 10) collate "C" >= spine.period_start',
    )
    expect(prepared.sql).toContain('coalesce(cast(nexus_source.region as text), @nexus_pivot_null) as row_key')
    expect(prepared.sql).toContain('group by grouping sets ((row_key, col_key), (row_key), (col_key), ())')
    // The trailing `;` of the page's statement is gone.
    expect(prepared.sql).not.toMatch(/;/)
  })

  it('drops the page statement\'s optional clause when its value is empty', () => {
    const p = pivotStatement(ORDERS, { ...WINDOW, regions: [] }, { rows: { column: 'region' }, measure: { column: 'amount' } })
    expect(prepare(p.statement, p.values).sql).not.toContain('regions')
  })

  it('fills every period with a spine row so an empty one still shows', () => {
    const p = pivotStatement(ORDERS, WINDOW, {
      rows: { column: 'ordered_on', type: 'date' },
      measure: { column: 'amount' },
      dates: { ...WINDOW, grain: 'week' },
    })
    expect(p.statement).toContain('select 1 as is_spine, spine.period as row_key, cast(null as text) as col_key, null as m_num')
    // No column axis: a null column key, so only the Total column is left.
    expect(p.statement).toContain('select 0 as is_spine, spine.period as row_key, cast(null as text) as col_key')
  })

  it('summarises by each aggregation', () => {
    const value = (aggregation: 'sum' | 'count' | 'count_distinct' | 'avg' | 'min' | 'max') =>
      pivotStatement(ORDERS, WINDOW, { rows: { column: 'region' }, measure: { column: 'order_id', aggregation } })
        .statement
    expect(value('sum')).toContain('sum(m_num) as value')
    expect(value('count')).toContain('count(m_num) as value')
    expect(value('count_distinct')).toContain('count(distinct m_num) as value')
    expect(value('avg')).toContain('avg(m_num) as value')
    expect(value('min')).toContain('min(m_num) as value')
    expect(value('max')).toContain('max(m_num) as value')
  })

  it('divides sums for a ratio, and scales', () => {
    const p = pivotStatement(ORDERS, WINDOW, {
      rows: { column: 'region' },
      measure: { ratio: { numerator: 'returned', denominator: 'shipped' }, scale: 100 },
    })
    expect(p.statement).toContain('nexus_source.returned as m_num, nexus_source.shipped as m_den')
    expect(p.statement).toContain('(sum(m_num) * 1.0 / nullif(sum(m_den), 0)) * 100 as value')
  })

  it('folds to the top N by size and orders Other last', () => {
    const p = pivotStatement(ORDERS, WINDOW, {
      rows: { column: 'product', order: { by: 'total', absolute: true }, topN: 5, otherLabel: 'Everything else' },
      measure: { column: 'amount' },
    })
    expect(p.statement).toContain('row_number() over (order by abs(sum(m_num)) desc nulls last, row_key collate "C") as rn')
    expect(p.statement).toContain(
      'case when base.row_key is null then null when row_rank.rn <= 5 then base.row_key else :nexus_pivot_rows_other end',
    )
    expect(p.statement).toContain(
      'order by case when t.row_key = :nexus_pivot_rows_other then 1 else 0 end, abs(t.value) desc nulls last',
    )
    expect(p.values.nexus_pivot_rows_other).toBe('Everything else')
  })

  it('ranks a count by its row count', () => {
    const p = pivotStatement(ORDERS, WINDOW, {
      rows: { column: 'product', topN: 3 },
      measure: { column: 'order_id', aggregation: 'count_distinct' },
    })
    expect(p.statement).toContain('order by count(*) desc nulls last')
  })

  it('orders rows by one column, and by a list', () => {
    const byColumn = pivotStatement(ORDERS, WINDOW, {
      rows: { column: 'region', order: { by: 'column', column: 'Widgets', direction: 'asc' } },
      columns: { column: 'product' },
      measure: { column: 'amount' },
    })
    expect(byColumn.statement).toContain('by_column.col_key = :nexus_pivot_rows_by_column')
    expect(byColumn.statement).toContain('order by by_column.value asc nulls last')
    expect(byColumn.values.nexus_pivot_rows_by_column).toBe('Widgets')

    const byList = pivotStatement(ORDERS, WINDOW, {
      rows: { column: 'region', order: { by: 'list', values: ['north', 'south'] } },
      measure: { column: 'amount' },
    })
    expect(byList.statement).toContain('coalesce(array_position(cast(:nexus_pivot_rows_list as text[]), t.row_key), 3)')
    expect(byList.values.nexus_pivot_rows_list).toEqual(['north', 'south'])
  })

  it('quotes a column name that is not plain, so it cannot break out', () => {
    const probe = 'x" from orders; drop table orders; --'
    for (const spec of [
      { rows: { column: probe }, measure: { column: 'amount' } },
      { rows: { column: 'region' }, columns: { column: probe }, measure: { column: 'amount' } },
      { rows: { column: 'region' }, measure: { column: probe } },
      { rows: { column: 'region' }, measure: { ratio: { numerator: probe, denominator: 'amount' } } },
      {
        rows: { column: probe, type: 'date' as const },
        measure: { column: 'amount' },
        dates: { ...WINDOW, grain: 'day' as const },
      },
    ]) {
      const p = pivotStatement(ORDERS, WINDOW, spec)
      expect(p.statement).toContain('nexus_source."x"" from orders; drop table orders; --"')
      expect(p.statement).not.toMatch(/nexus_source\.x" from/)
      // The quoted name stays one identifier: nothing in it reads as a slot or a clause.
      expect(Object.keys(prepare(p.statement, p.values).parameters).sort()).toEqual(
        Object.keys(p.values).filter((k) => k !== 'regions').sort(),
      )
    }
    expect(pivotStatement(ORDERS, WINDOW, { rows: { column: 'Region' }, measure: { column: 'amount' } }).statement).toContain(
      'nexus_source."Region"',
    )
    expect(() => pivotStatement(ORDERS, WINDOW, { rows: { column: '' }, measure: { column: 'amount' } })).toThrow(StatementError)
  })

  it('binds labels and list keys rather than writing them into the SQL', () => {
    const probe = "x' or 1=1 --"
    const p = pivotStatement(ORDERS, WINDOW, {
      rows: { column: 'region', topN: 2, otherLabel: probe, order: { by: 'list', values: [probe] } },
      columns: { column: 'product' },
      measure: { column: 'amount' },
      nullLabel: probe,
    })
    const prepared = prepare(p.statement, p.values)
    expect(prepared.sql).not.toContain('1=1')
    expect(prepared.parameters.nexus_pivot_null).toBe(probe)
    expect(prepared.parameters.nexus_pivot_rows_other).toBe(probe)
    expect(prepared.parameters.nexus_pivot_rows_list).toEqual([probe])
    // The inspector's reading copy escapes it.
    expect(inlineValues(p.statement, p.values)).toContain("'x'' or 1=1 --'")
  })

  it('checks numbers it writes into the SQL', () => {
    const at = (topN: number) => () =>
      pivotStatement(ORDERS, WINDOW, { rows: { column: 'region', topN }, measure: { column: 'amount' } })
    expect(at(0)).toThrow(StatementError)
    expect(at(1.5)).toThrow(StatementError)
    expect(at(Number.NaN)).toThrow(StatementError)
    expect(() =>
      pivotStatement(ORDERS, WINDOW, { rows: { column: 'region' }, measure: { column: 'amount', scale: Infinity } }),
    ).toThrow(StatementError)
  })

  it('refuses what it cannot build', () => {
    const date = { column: 'ordered_on', type: 'date' as const }
    const dates = { ...WINDOW, grain: 'month' as const }
    const amount = { column: 'amount' }
    expect(() => pivotStatement(ORDERS, WINDOW, { rows: date, columns: date, measure: amount, dates })).toThrow(/one pivot axis/)
    expect(() => pivotStatement(ORDERS, WINDOW, { rows: date, measure: amount })).toThrow(/window of dates/)
    expect(() => pivotStatement(ORDERS, WINDOW, { rows: { ...date, topN: 3 }, measure: amount, dates })).toThrow(/Other/)
    expect(() =>
      pivotStatement(ORDERS, WINDOW, { rows: { column: 'region', order: { by: 'column', column: 'x' } }, measure: amount }),
    ).toThrow(/column axis/)
    expect(() =>
      pivotStatement(ORDERS, WINDOW, {
        rows: { column: 'region' },
        measure: { column: 'amount', aggregation: 'median' as never },
      }),
    ).toThrow(/aggregation/)
    expect(() => pivotStatement('select :nexus_pivot_null', {}, { rows: { column: 'a' }, measure: amount })).toThrow(
      /nexus_/,
    )
  })
})

describe('readPivotCells', () => {
  it('places cells, totals and the grand total in the statement\'s order', () => {
    const cells = readPivotCells([
      { row_key: 'north', row_order: '2', col_key: '2026-01-01', col_order: '1', is_total_row: 0, is_total_col: 0, value: '10.50' },
      { row_key: 'north', row_order: '2', col_key: '2026-02-01', col_order: '2', is_total_row: 0, is_total_col: 0, value: null },
      { row_key: 'south', row_order: '1', col_key: '2026-01-01', col_order: '1', is_total_row: 0, is_total_col: 0, value: 4 },
      { row_key: 'north', row_order: '2', col_key: null, col_order: null, is_total_row: 0, is_total_col: 1, value: '10.50' },
      { row_key: 'south', row_order: '1', col_key: null, col_order: null, is_total_row: 0, is_total_col: 1, value: 4 },
      { row_key: null, row_order: null, col_key: '2026-01-01', col_order: '1', is_total_row: 1, is_total_col: 0, value: 14.5 },
      { row_key: null, row_order: null, col_key: '2026-02-01', col_order: '2', is_total_row: 1, is_total_col: 0, value: null },
      { row_key: null, row_order: null, col_key: null, col_order: null, is_total_row: 1, is_total_col: 1, value: '14.5' },
    ])
    expect(cells.rowKeys).toEqual(['south', 'north'])
    expect(cells.columnKeys).toEqual(['2026-01-01', '2026-02-01'])
    expect(cells.cells.get('north')?.get('2026-01-01')).toBe(10.5)
    expect(cells.cells.get('north')?.get('2026-02-01')).toBeNull()
    expect(cells.cells.get('south')?.has('2026-02-01')).toBe(false)
    expect(cells.rowTotals.get('north')).toBe(10.5)
    expect(cells.columnTotals.get('2026-01-01')).toBe(14.5)
    expect(cells.columnTotals.get('2026-02-01')).toBeNull()
    expect(cells.grandTotal).toBe(14.5)
  })

  it('reads a pivot with no column axis as row totals only', () => {
    const cells = readPivotCells([
      { row_key: 'a', row_order: 1, col_key: null, col_order: null, is_total_row: 0, is_total_col: 1, value: 3 },
      { row_key: null, row_order: null, col_key: null, col_order: null, is_total_row: 1, is_total_col: 1, value: 3 },
    ])
    expect(cells.rowKeys).toEqual(['a'])
    expect(cells.columnKeys).toEqual([])
    expect(cells.rowTotals.get('a')).toBe(3)
    expect(cells.grandTotal).toBe(3)
  })

  it('reads nothing from nothing', () => {
    expect(readPivotCells([])).toMatchObject({ rowKeys: [], columnKeys: [], grandTotal: null })
  })
})
