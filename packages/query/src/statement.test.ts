import { describe, expect, it } from 'vitest'

import { prepare, slotsOf, StatementError } from './statement'

describe('prepare: slots', () => {
  it('turns a slot into a bound parameter', () => {
    expect(prepare('select * from t where d >= :from', { from: '2026-01-01' })).toEqual({
      sql: 'select * from t where d >= @from',
      parameters: { from: '2026-01-01' },
    })
  })

  it('binds a repeated slot once', () => {
    const out = prepare('select :x as a, :x as b', { x: 1 })
    expect(out.sql).toBe('select @x as a, @x as b')
    expect(out.parameters).toEqual({ x: 1 })
  })

  it('keeps a value that tries to break out as one parameter', () => {
    const attack = "'; drop table ledger; --"
    const out = prepare('select * from t where name = :name', { name: attack })
    expect(out.sql).toBe('select * from t where name = @name')
    expect(out.parameters.name).toBe(attack)
  })

  it('binds null as null', () => {
    expect(prepare('select :x', { x: null }).parameters).toEqual({ x: null })
  })

  it('refuses a missing value outside an optional clause', () => {
    expect(() => prepare('select :x', {})).toThrow(StatementError)
    expect(() => prepare('select :x', {})).toThrow('No value for :x')
  })

  it('refuses values a slot cannot take', () => {
    expect(() => prepare('select :x', { x: { a: 1 } as never })).toThrow(StatementError)
    expect(() => prepare('select :x', { x: Number.NaN })).toThrow(StatementError)
    expect(() => prepare('select :x', { x: [null] as never })).toThrow(StatementError)
  })

  it('ignores values the statement does not use', () => {
    expect(prepare('select 1', { unused: 'x' }).parameters).toEqual({})
  })
})

describe('prepare: what is not a slot', () => {
  it('leaves casts alone', () => {
    expect(prepare('select :d::date, x::text', { d: '2026-01-01' }).sql).toBe(
      'select @d::date, x::text',
    )
  })

  it('leaves strings, quoted names, comments and dollar quotes alone', () => {
    const sql = [
      "select ':a' as s, \"col:b\" as q, $$ :c $$ as d, $t$ :e $t$ as e",
      '-- :f',
      '/* :g */ from t where x = :h',
    ].join('\n')
    const out = prepare(sql, { h: 1 })
    expect(out.parameters).toEqual({ h: 1 })
    expect(out.sql).toContain("':a'")
    expect(out.sql).toContain('"col:b"')
    expect(out.sql).toContain('$$ :c $$')
    expect(out.sql).toContain('$t$ :e $t$')
    expect(out.sql).toContain('-- :f')
    expect(out.sql).toContain('/* :g */')
    expect(out.sql).toContain('x = @h')
  })

  it("handles '' inside a string", () => {
    expect(prepare("select 'it''s :x' as s, :y", { y: 2 }).sql).toBe(
      "select 'it''s :x' as s, @y",
    )
  })

  it('leaves Postgres @ operators alone', () => {
    expect(prepare("select tags @> array['a'] from t where :x", { x: true }).sql).toBe(
      "select tags @> array['a'] from t where @x",
    )
  })
})

describe('prepare: optional clauses', () => {
  const sql = 'select * from t where true [[ and c = :c ]] order by 1'

  it('keeps a clause whose slots all have values', () => {
    expect(prepare(sql, { c: 'food' }).sql).toBe(
      'select * from t where true  and c = @c  order by 1',
    )
  })

  it('drops a clause when a slot is missing, null, blank or an empty list', () => {
    for (const c of [undefined, null, '', '  ', []]) {
      const out = prepare(sql, { c })
      expect(out.sql).toBe('select * from t where true  order by 1')
      expect(out.parameters).toEqual({})
    }
  })

  it('drops a clause when any one of its slots is empty', () => {
    const two = 'select 1 [[ where a between :lo and :hi ]]'
    expect(prepare(two, { lo: 1 }).sql).toBe('select 1')
    expect(prepare(two, { lo: 1, hi: 2 }).sql).toBe('select 1  where a between @lo and @hi')
  })

  it('keeps false and zero', () => {
    expect(prepare(sql, { c: 0 }).parameters).toEqual({ c: 0 })
    expect(prepare(sql, { c: false }).parameters).toEqual({ c: false })
  })

  it('refuses nested and unbalanced clauses', () => {
    expect(() => prepare('select 1 [[ and [[ x ]] ]]')).toThrow('cannot hold another')
    expect(() => prepare('select 1 [[ and x')).toThrow('[[ with no ]]')
    expect(() => prepare('select 1 ]]')).toThrow(']] with no [[')
  })

  it('ignores brackets inside strings', () => {
    expect(prepare("select '[[' as a, ']]' as b").sql).toBe("select '[[' as a, ']]' as b")
  })
})

describe('prepare: lists', () => {
  it('turns in (:list) into = any(@list)', () => {
    const out = prepare('select * from t where c in (:cs)', { cs: ['a', 'b'] })
    expect(out.sql).toBe('select * from t where c = any(@cs)')
    expect(out.parameters).toEqual({ cs: ['a', 'b'] })
  })

  it('turns not in (:list) into <> all(@list)', () => {
    expect(prepare('select * from t where c NOT IN ( :cs ) and d', { cs: [1] }).sql).toBe(
      'select * from t where c <> all(@cs) and d',
    )
  })

  it('works inside an optional clause', () => {
    const sql = 'select * from t where true [[ and c in (:cs) ]]'
    expect(prepare(sql, { cs: ['x'] }).sql).toBe(
      'select * from t where true  and c = any(@cs)',
    )
    expect(prepare(sql, { cs: [] }).sql).toBe('select * from t where true')
  })

  it('leaves in (:x) alone for a single value', () => {
    expect(prepare('select * from t where c in (:c)', { c: 'a' }).sql).toBe(
      'select * from t where c in (@c)',
    )
  })
})

describe('slotsOf', () => {
  it('lists slot names in first-use order, inside clauses too', () => {
    expect(slotsOf("select :b, ':x', :a [[ and :c ]] :b")).toEqual(['b', 'a', 'c'])
  })
})
