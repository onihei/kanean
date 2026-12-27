import { describe, it, expect } from 'vitest'
import { yen } from '@kanean/shared'
import { salaryIncome } from '../salary.js'

/** 期待値の出典: 国税庁「確定申告の手引き」令和6・7・8年分の計算欄と設例。 */
const of = (year: number) => (revenue: number) => salaryIncome(year, yen(revenue))

describe('salaryIncome — 給与所得の金額', () => {
  it('手引きの設例: 令和8年分 2,320,500円 → 1,544,000円、令和6年分 1,920,500円 → 1,264,000円', () => {
    expect(of(2026)(2_320_500)).toBe(1_544_000)
    expect(of(2024)(1_920_500)).toBe(1_264_000)
  })

  it('令和8・9年分: 74万円までは 0円。219万1千円から220万円までは決まった額', () => {
    const income = of(2026)
    expect(income(0)).toBe(0)
    expect(income(740_999)).toBe(999)
    expect(income(740_000)).toBe(0)
    expect(income(741_000)).toBe(1_000)
    expect(income(2_190_999)).toBe(1_450_999)
    expect(income(2_191_000)).toBe(1_451_000)
    expect(income(2_193_000)).toBe(1_453_000)
    expect(income(2_196_000)).toBe(1_456_000)
    expect(income(2_199_999)).toBe(1_456_000)
    expect(income(2_200_000)).toBe(1_460_000)
    expect(of(2027)(2_200_000)).toBe(1_460_000)
  })

  it('令和7年分: 65万円までは 0円、190万円からは 4で割る計算', () => {
    const income = of(2025)
    expect(income(650_000)).toBe(0)
    expect(income(1_200_000)).toBe(550_000)
    expect(income(1_899_999)).toBe(1_249_999)
    expect(income(1_900_000)).toBe(1_250_000)
  })

  it('令和2〜6年分: 162万8千円から180万円までは 2.4倍の計算', () => {
    const income = of(2024)
    expect(income(1_618_999)).toBe(1_068_999)
    expect(income(1_619_000)).toBe(1_069_000)
    expect(income(1_620_000)).toBe(1_070_000)
    expect(income(1_622_000)).toBe(1_072_000)
    expect(income(1_624_000)).toBe(1_074_000)
    expect(income(1_628_000)).toBe(1_076_800)
    expect(income(1_799_999)).toBe(1_177_600)
    expect(income(1_800_000)).toBe(1_180_000)
  })

  it('360万円・660万円・850万円の境目は、年分によらない', () => {
    for (const year of [2024, 2025, 2026]) {
      const income = of(year)
      expect(income(3_599_999)).toBe(2_437_200)
      expect(income(3_600_000)).toBe(2_440_000)
      expect(income(6_599_999)).toBe(4_836_800)
      expect(income(6_600_000)).toBe(4_840_000)
      expect(income(6_600_005)).toBe(4_840_004) // 1円未満は切り捨て
      expect(income(8_499_999)).toBe(6_549_999)
      expect(income(8_500_000)).toBe(6_550_000)
      expect(income(12_000_000)).toBe(10_050_000)
    }
  })

  it('表の無い年分は計算しない', () => {
    expect(() => of(2019)(3_000_000)).toThrow('2019年分の税制データがありません')
  })
})
