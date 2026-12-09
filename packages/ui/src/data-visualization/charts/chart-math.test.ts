import { describe, expect, it } from 'vitest'

import { nearestIndex, toNumber, toTime, valueExtent } from './chart-math'

describe('toNumber', () => {
  it('reads numbers and numeric strings', () => {
    expect(toNumber(3)).toBe(3)
    expect(toNumber('1234.50')).toBe(1234.5)
    expect(toNumber(BigInt(7))).toBe(7)
  })
  it('gives null for anything else', () => {
    for (const v of [null, undefined, '', '  ', 'abc', Number.NaN, Infinity, {}]) expect(toNumber(v)).toBeNull()
  })
})

describe('toTime', () => {
  it('reads a date alone as local midnight of that day', () => {
    const t = toTime('2026-12-09')!
    const d = new Date(t)
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()]).toEqual([2026, 11, 9, 0])
  })
  it('reads Dates, epoch ms and ISO times', () => {
    expect(toTime(new Date(5))).toBe(5)
    expect(toTime(5)).toBe(5)
    expect(toTime('2026-12-09T12:00:00Z')).toBe(Date.UTC(2026, 11, 9, 12))
  })
  it('gives null for what is not a time', () => {
    expect(toTime('soon')).toBeNull()
    expect(toTime(null)).toBeNull()
  })
})

describe('valueExtent', () => {
  it('covers the values and zero', () => {
    expect(valueExtent([5, 10, null])).toEqual([0, 10])
    expect(valueExtent([-3, 4])).toEqual([-3, 4])
  })
  it('covers what must show, such as a target', () => {
    expect(valueExtent([10, 20], [0, 50])).toEqual([0, 50])
  })
  it('is never empty or zero-width', () => {
    expect(valueExtent([])).toEqual([0, 1])
    expect(valueExtent([0])).toEqual([0, 1])
    expect(valueExtent([7], [])).toEqual([0, 7])
    expect(valueExtent([-7], [])).toEqual([-7, 0])
  })
})

describe('nearestIndex', () => {
  it('finds the nearest value', () => {
    expect(nearestIndex([0, 10, 20], 4)).toBe(0)
    expect(nearestIndex([0, 10, 20], 6)).toBe(1)
    expect(nearestIndex([0, 10, 20], 99)).toBe(2)
    expect(nearestIndex([], 1)).toBe(-1)
  })
})
