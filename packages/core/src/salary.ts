import { applyRate, yen, type Yen } from '@kanean/shared'
import { forYear, type YearRow } from './taxYear.js'

/**
 * 給与所得の金額（収入金額 − 給与所得控除）。
 *
 * 出典: 国税庁「確定申告の手引き」（令和6・7・8年分）の給与所得の計算欄と、タックスアンサー No.1410。
 * 令和8・9年分の表は 2年分だけの額なので、令和10年分からは新しい表を確かめて行を足す。
 *
 * ⚠️ legalRisk:high — 特定支出控除と所得金額調整控除（収入850万円超で23歳未満の扶養親族がいる人など）は扱わない。
 */

interface SalaryTable {
  /** 給与所得控除の最低額。収入がここまでなら所得は 0。 */
  least: number
  /** 収入から最低額を引くだけの範囲の、収入の上端（円・未満）。 */
  below: number
  /** 計算式でなく決まった額になる範囲。[収入の上端（円・未満）, 所得] */
  fixed: readonly (readonly [below: number, income: number])[]
}

const SALARY_TABLES: readonly YearRow<SalaryTable>[] = [
  // 令和8・9年分
  {
    from: 2026,
    value: {
      least: 740_000,
      below: 2_191_000,
      fixed: [
        [2_193_000, 1_451_000],
        [2_196_000, 1_453_000],
        [2_200_000, 1_456_000],
      ],
    },
  },
  // 令和7年分
  { from: 2025, value: { least: 650_000, below: 1_900_000, fixed: [] } },
  // 令和2〜6年分
  {
    from: 2020,
    value: {
      least: 550_000,
      below: 1_619_000,
      fixed: [
        [1_620_000, 1_069_000],
        [1_622_000, 1_070_000],
        [1_624_000, 1_072_000],
        [1_628_000, 1_074_000],
      ],
    },
  },
]

/** 1年分の給与の収入（源泉徴収票の支払金額の合計）から、給与所得の金額を求める。 */
export function salaryIncome(year: number, revenue: Yen): Yen {
  const { least, below, fixed } = forYear(SALARY_TABLES, year)
  if (revenue < below) return yen(Math.max(0, revenue - least))
  const step = fixed.find(([upTo]) => revenue < upTo)
  if (step) return yen(step[1])
  if (revenue >= 8_500_000) return yen(revenue - 1_950_000)
  if (revenue >= 6_600_000) return yen(applyRate(revenue, 9, 10) - 1_100_000)
  // 660万円までは、4で割って千円未満を切り捨てた額から計算する。
  const quarter = yen(Math.floor(revenue / 4_000) * 1_000)
  if (revenue >= 3_600_000) return yen(applyRate(quarter, 32, 10) - 440_000)
  if (revenue >= 1_800_000) return yen(applyRate(quarter, 28, 10) - 80_000)
  return yen(applyRate(quarter, 24, 10) + 100_000)
}
