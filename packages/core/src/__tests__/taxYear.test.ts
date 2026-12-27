import { describe, it, expect } from 'vitest'
import { yen } from '@kanean/shared'
import {
  basicDeduction,
  blueDeductionLimits,
  dependentIncomeLimit,
  minorAssetLimit,
  residentBasicDeduction,
  singleParentDeduction,
  surtaxLabel,
  taxYearOf,
} from '../taxYear.js'

describe('taxYearOf — 会計年度の開始日から年分', () => {
  it('開始日の西暦を返す', () => {
    expect(taxYearOf('2026-01-01')).toBe(2026)
    expect(taxYearOf('2026-07-15')).toBe(2026) // 年の途中の開業
  })
  it('日付でない値は RangeError', () => {
    expect(() => taxYearOf('令和8年')).toThrow(RangeError)
    expect(() => taxYearOf('')).toThrow(RangeError)
  })
})

describe('basicDeduction — 所得税の基礎控除（年分 × 合計所得金額）', () => {
  // 境界は「以下」。上限ちょうどと +1 円を対で固定する。
  it.each([
    // 令和8年分（手引き 21ページ）
    [2026, 0, 1_040_000],
    [2026, 4_890_000, 1_040_000],
    [2026, 4_890_001, 670_000],
    [2026, 6_550_000, 670_000],
    [2026, 6_550_001, 620_000],
    [2026, 23_500_000, 620_000],
    [2026, 23_500_001, 480_000],
    [2026, 24_000_001, 320_000],
    [2026, 24_500_001, 160_000],
    [2026, 25_000_000, 160_000],
    [2026, 25_000_001, 0],
    // 令和9年分は8年分と同じ
    [2027, 4_890_000, 1_040_000],
    // 令和10年分〜
    [2028, 1_320_000, 990_000],
    [2028, 1_320_001, 620_000],
    // 令和7年分
    [2025, 1_320_000, 950_000],
    [2025, 1_320_001, 880_000],
    [2025, 3_360_001, 680_000],
    [2025, 4_890_001, 630_000],
    [2025, 6_550_001, 580_000],
    // 令和6年分まで
    [2024, 3_000_000, 480_000],
    [2020, 24_000_001, 320_000],
    [2019, 30_000_000, 380_000],
  ])('%i年分・合計所得 %i円 → %i円', (year, income, expected) => {
    expect(basicDeduction(year, yen(income))).toBe(expected)
  })

  it('赤字でも満額（所得0と同じ段）', () => {
    expect(basicDeduction(2026, yen(-500_000))).toBe(1_040_000)
  })
})

describe('年分で変わるその他の数値', () => {
  it('住民税の基礎控除は43万円のまま（所得税とは別）', () => {
    expect(residentBasicDeduction(2026, yen(3_000_000))).toBe(430_000)
    expect(residentBasicDeduction(2026, yen(24_000_001))).toBe(290_000)
    expect(residentBasicDeduction(2026, yen(25_000_001))).toBe(0)
  })
  it('扶養の所得上限・ひとり親控除', () => {
    expect(dependentIncomeLimit(2024)).toBe(480_000)
    expect(dependentIncomeLimit(2025)).toBe(580_000)
    expect(dependentIncomeLimit(2026)).toBe(620_000)
    expect(singleParentDeduction(2026)).toBe(350_000)
    expect(singleParentDeduction(2027)).toBe(380_000)
  })
  it('青色申告特別控除の段階は令和9年分で変わる', () => {
    expect(blueDeductionLimits(2026)).toEqual({
      eTaxAndBooks: 650_000,
      eTax: 650_000,
      books: 650_000,
      paper: 550_000,
    })
    expect(blueDeductionLimits(2027)).toEqual({
      eTaxAndBooks: 750_000,
      eTax: 650_000,
      books: 100_000,
      paper: 100_000,
    })
  })
  it('少額減価償却資産の上限は取得日で変わる（令和8年4月1日から40万円未満）', () => {
    expect(minorAssetLimit('2026-03-31')).toBe(300_000)
    expect(minorAssetLimit('2026-04-01')).toBe(400_000)
  })
  it('上乗せ税の税目名は令和9年分から変わる', () => {
    expect(surtaxLabel(2026)).toBe('復興特別所得税')
    expect(surtaxLabel(2027)).toBe('復興特別所得税・防衛特別所得税')
  })
})
