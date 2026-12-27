import { describe, it, expect } from 'vitest'
import {
  isInFiscalPeriod,
  assertInFiscalPeriod,
  namedDate,
  OutOfFiscalPeriodError,
} from '../fiscalPeriod.js'

const FY = { startDate: '2026-01-01', endDate: '2026-12-31' }

describe('会計期間ゲート（fiscalPeriod）', () => {
  it('範囲内は真', () => {
    expect(isInFiscalPeriod(FY, '2026-08-02')).toBe(true)
  })

  it('期首・期末ちょうどを含む（両端を含む）', () => {
    expect(isInFiscalPeriod(FY, '2026-01-01')).toBe(true)
    expect(isInFiscalPeriod(FY, '2026-12-31')).toBe(true)
  })

  it('前年・翌年は偽（繰越を跨いだ取込明細がここに落ちる）', () => {
    expect(isInFiscalPeriod(FY, '2025-12-31')).toBe(false)
    expect(isInFiscalPeriod(FY, '2027-01-01')).toBe(false)
  })

  it('assert は範囲内なら投げない', () => {
    expect(() => assertInFiscalPeriod(FY, '2026-06-15')).not.toThrow()
  })

  it('assert は範囲外で OutOfFiscalPeriodError（どの日付が、どの年度に入らないかを書く）', () => {
    expect(() => assertInFiscalPeriod(FY, '2025-08-02')).toThrow(OutOfFiscalPeriodError)
    expect(() => assertInFiscalPeriod(FY, '2025-08-02')).toThrow(
      '取引日（2025/8/2）は、2026年度の日付ではありません',
    )
    expect(() => assertInFiscalPeriod(FY, '2025-12-10', '取込明細の日付')).toThrow(
      '取込明細の日付（2025/12/10）は、',
    )
  })

  it('日付が無い・実在しないときは、そう書く', () => {
    expect(() => assertInFiscalPeriod(FY, '')).toThrow('取引日を入れてください')
    expect(() => namedDate('2026-02-30', '出金日')).toThrow(
      '出金日（2026-02-30）は、日付として読めません',
    )
  })
})
