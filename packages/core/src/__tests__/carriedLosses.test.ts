import { describe, it, expect } from 'vitest'
import { yen } from '@kanean/shared'
import { applyCarriedLosses, type LossesByYear } from '../carriedLosses.js'
import { basicDeduction } from '../taxYear.js'
import { computeIncomeTaxReturn } from '../incomeTax.js'
import { resolveDeductions } from '../deductions.js'

const run = (totalIncome: number, losses: LossesByYear = {}, { year = 2026, blue = true } = {}) =>
  applyCarriedLosses({ year, totalIncome: yen(totalIncome), losses, blue })

describe('applyCarriedLosses — 赤字の繰越控除', () => {
  it('古い年の赤字から順に引き、引ききれない分を翌年へ回す', () => {
    const r = run(3_000_000, { 2023: 1_000_000, 2024: 1_500_000, 2025: 2_000_000 })
    expect(r.years).toEqual([
      { year: 2023, amount: 1_000_000, used: 1_000_000, left: 0 },
      { year: 2024, amount: 1_500_000, used: 1_500_000, left: 0 },
      { year: 2025, amount: 2_000_000, used: 500_000, left: 1_500_000 },
    ])
    expect(r.used).toBe(3_000_000)
    expect(r.next).toEqual({ 2025: 1_500_000 })
    expect(r.lossForm).toBe(true)
  })

  it('全部引けたら、第四表は要らない', () => {
    const r = run(5_350_000, { 2025: 2_000_000 })
    expect(r).toMatchObject({ used: 2_000_000, next: {}, lossForm: false })
  })

  it('3年前の赤字の残りは、翌年へ回らない', () => {
    const r = run(400_000, { 2023: 1_000_000, 2025: 300_000 })
    expect(r.years[0]).toEqual({ year: 2023, amount: 1_000_000, used: 400_000, left: 600_000 })
    expect(r.next).toEqual({ 2025: 300_000 })
  })

  it('4年より前の赤字は数えない', () => {
    expect(run(1_000_000, { 2022: 5_000_000 })).toMatchObject({
      used: 0,
      next: {},
      lossForm: false,
    })
  })

  it('青色申告の赤字の年は、前からの赤字を残したまま、今年の赤字も繰り越す', () => {
    const r = run(-800_000, { 2024: 500_000 })
    expect(r.used).toBe(0)
    expect(r.next).toEqual({ 2024: 500_000, 2026: 800_000 })
    expect(r.lossForm).toBe(true)
  })

  it('白色申告の年の赤字は繰り越せないが、青色のときの赤字は引ける', () => {
    expect(run(-800_000, {}, { blue: false }).next).toEqual({})
    expect(run(1_000_000, { 2025: 700_000 }, { blue: false })).toMatchObject({
      used: 700_000,
      next: {},
    })
  })

  it('3年続けて使うと、余りが正しく次の年へ渡る', () => {
    let losses = run(-3_000_000, {}, { year: 2024 }).next
    const used = [500_000, 1_000_000, 900_000, 2_000_000].map((income, i) => {
      const r = run(income, losses, { year: 2025 + i })
      losses = r.next
      return r.used
    })
    // 300万円の赤字は、3年目の90万円までで240万円を使い、残り60万円は4年目には引けない。
    expect(used).toEqual([500_000, 1_000_000, 900_000, 0])
  })
})

describe('赤字を引いた後の税額', () => {
  it('2025年の赤字200万円を、2026年の所得535万円から引く → 174,000円（引かなければ 519,100円）', () => {
    const totalIncome = yen(5_350_000)
    const tax = (used: number) =>
      computeIncomeTaxReturn({
        totalIncome: yen(totalIncome - used),
        totalDeductions: basicDeduction(2026, totalIncome),
        withholding: yen(0),
        estimatedPrepaid: yen(0),
      }).payable
    expect(
      tax(
        applyCarriedLosses({ year: 2026, totalIncome, losses: { 2025: 2_000_000 }, blue: true })
          .used,
      ),
    ).toBe(174_000)
    expect(tax(0)).toBe(519_100)
  })

  it('基礎控除は引く前の所得、医療費と寄附金は引いた後の所得で決まる', () => {
    const deductions = (incomeAfterLosses?: number) =>
      resolveDeductions({
        year: 2026,
        totalIncome: yen(5_350_000),
        ...(incomeAfterLosses !== undefined && { incomeAfterLosses: yen(incomeAfterLosses) }),
        manual: {},
        worksheet: {
          medical: { paid: 150_000, reimbursed: 0, selfMedication: false },
          donation: { furusato: 500_000, other: 0 },
        },
      })
    const amount = (rows: ReturnType<typeof deductions>, key: string) =>
      rows.find((d) => d.key === key)?.amount
    const after = deductions(1_000_000)
    expect(amount(after, 'basic')).toBe(670_000)
    expect(amount(after, 'medical')).toBe(100_000) // 15万円 − 100万円の5%
    expect(amount(after, 'donation')).toBe(398_000) // 100万円の40% − 2,000円
    expect(amount(deductions(), 'medical')).toBe(50_000)
    expect(amount(deductions(), 'donation')).toBe(498_000)
  })
})
