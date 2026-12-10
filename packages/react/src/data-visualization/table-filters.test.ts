import { describe, expect, it } from 'vitest'

import { tableFilters } from './data-table'

const VIEWS = [{ key: 'open', label: 'Open', filters: [{ column: 'state', op: 'eq' as const, value: 'open' }] }]
const COLUMNS = [
  { key: 'region', filter: 'distinct' as const },
  { key: 'is_paid', filter: 'boolean' as const },
  { key: 'days', filter: 'range' as const },
]

describe('tableFilters', () => {
  it('puts the view first, then a list as `in`', () => {
    expect(tableFilters(VIEWS, { view: 'open', search: '', picked: { region: ['north'] } }, COLUMNS)).toEqual([
      { column: 'state', op: 'eq', value: 'open' },
      { column: 'region', op: 'in', value: ['north'] },
    ])
  })

  it('turns one of Yes / No into `= true` or `= false`, and both into nothing', () => {
    const pick = (list: Array<string>) =>
      tableFilters([], { view: '', search: '', picked: { is_paid: list } }, COLUMNS)
    expect(pick(['true'])).toEqual([{ column: 'is_paid', op: 'eq', value: true }])
    expect(pick(['false'])).toEqual([{ column: 'is_paid', op: 'eq', value: false }])
    expect(pick(['true', 'false'])).toEqual([])
  })

  it('turns a range into gte / lte, with an open end left out and junk ignored', () => {
    const pick = (list: Array<string>) => tableFilters([], { view: '', search: '', picked: { days: list } }, COLUMNS)
    expect(pick(['7', ''])).toEqual([{ column: 'days', op: 'gte', value: 7 }])
    expect(pick(['', '$1,000'])).toEqual([{ column: 'days', op: 'lte', value: 1000 }])
    expect(pick(['2', '9'])).toEqual([
      { column: 'days', op: 'gte', value: 2 },
      { column: 'days', op: 'lte', value: 9 },
    ])
    expect(pick(['abc', ''])).toEqual([])
  })

  it('treats every pick as a list without the columns (the older call)', () => {
    expect(tableFilters([], { view: '', search: '', picked: { is_paid: ['true'] } })).toEqual([
      { column: 'is_paid', op: 'in', value: ['true'] },
    ])
  })
})
