import { describe, expect, it } from 'vitest'
import {
  addDays,
  addMonths,
  dayOfMonth,
  daysBetween,
  dueOn,
  isDate,
  monthsBetween,
  termBetween,
} from '../calendar.js'

describe('日付の計算', () => {
  it('月末は月末のまま動く。ふつうの日は同じ日に動き、月に無い日は月末になる', () => {
    expect(addMonths('2026-11-30', 1)).toBe('2026-12-31')
    expect(addMonths('2026-12-31', 2)).toBe('2027-02-28')
    expect(addMonths('2026-10-25', 1)).toBe('2026-11-25')
    expect(addMonths('2027-01-30', 1)).toBe('2027-02-28')
    expect(addMonths('2028-01-30', 1)).toBe('2028-02-29')
  })
  it('何か月後の何日', () => {
    expect(dayOfMonth('2026-12-15', 1, 31)).toBe('2027-01-31')
    expect(dayOfMonth('2026-12-15', 2, 31)).toBe('2027-02-28')
    expect(dayOfMonth('2026-12-15', 0, 10)).toBe('2026-12-10')
  })
  it('月数と日数', () => {
    expect(monthsBetween('2026-11-30', '2027-02-01')).toBe(3)
    expect(daysBetween('2026-12-27', '2027-01-03')).toBe(7)
    expect(addDays('2026-12-27', 7)).toBe('2027-01-03')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
  })
  it('支払いの約束を読み取り、別の請求日に当てはめる', () => {
    const nextMonthEnd = termBetween('2026-11-30', '2026-12-31')
    expect(nextMonthEnd).toEqual({ month: 1, day: 31 })
    expect(dueOn('2027-01-31', nextMonthEnd)).toBe('2027-02-28')
    expect(dueOn('2026-12-20', termBetween('2026-11-20', '2027-01-10'))).toBe('2027-02-10')
  })
})

it('実在する日付だけを日付とみなす', () => {
  expect(['2024-02-29', '2026-12-31'].every(isDate)).toBe(true)
  expect(
    [
      '2026-02-29',
      '2026-02-30',
      '2026-13-01',
      '2026-00-10',
      '2026-1-1',
      '2026/01/01',
      '',
      null,
      undefined,
      20260101,
    ].some(isDate),
  ).toBe(false)
})
