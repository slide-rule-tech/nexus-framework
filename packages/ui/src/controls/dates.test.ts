import { describe, expect, it } from 'vitest'

import { addDays, addMonths, formatDate, formatRange, isDay, today } from './dates'

describe('today', () => {
  it('reads the local calendar day, not the UTC one', () => {
    expect(today(new Date(2026, 11, 9, 23, 59))).toBe('2026-12-09')
    expect(today(new Date(2026, 0, 1, 0, 0))).toBe('2026-01-01')
  })
})

describe('addDays', () => {
  it('moves across month and year ends', () => {
    expect(addDays('2026-12-09', -6)).toBe('2026-12-03')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
    expect(addDays('2024-03-01', -1)).toBe('2024-02-29')
  })
  it('is not shifted by daylight saving', () => {
    expect(addDays('2026-03-07', 2)).toBe('2026-03-09')
    expect(addDays('2026-11-02', -2)).toBe('2026-10-31')
  })
})

describe('addMonths', () => {
  it('clamps to the last day of a shorter month', () => {
    expect(addMonths('2026-03-31', -1)).toBe('2026-02-28')
    expect(addMonths('2024-03-31', -1)).toBe('2024-02-29')
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28')
    expect(addMonths('2026-05-31', 1)).toBe('2026-06-30')
  })
  it('crosses years both ways', () => {
    expect(addMonths('2026-12-09', -3)).toBe('2026-09-09')
    expect(addMonths('2026-02-15', -3)).toBe('2025-11-15')
    expect(addMonths('2026-11-15', 3)).toBe('2027-02-15')
    expect(addMonths('2026-06-15', -18)).toBe('2024-12-15')
  })
})

describe('formatRange', () => {
  it('writes both ends for people', () => {
    expect(formatRange({ from: '2026-12-01', to: '2026-12-09' })).toBe('Dec 1, 2026 – Dec 9, 2026')
    expect(formatDate('2000-01-01')).toBe('Jan 1, 2000')
  })
})

describe('isDay', () => {
  it('accepts real days only', () => {
    expect(isDay('2024-02-29')).toBe(true)
    expect(isDay('2026-02-29')).toBe(false)
    expect(isDay('2026-13-01')).toBe(false)
    expect(isDay('')).toBe(false)
    expect(isDay('2026-1-1')).toBe(false)
  })
})
