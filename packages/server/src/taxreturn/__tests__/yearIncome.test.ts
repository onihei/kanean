import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Salary } from '@kanean/shared'
import { yen } from '@kanean/shared'
import { DbRouter, type DataDb } from '../../db/router.js'
import { seedDataPlane } from '../../db/data/seed.js'
import { fiscalYears } from '../../db/data/schema.js'
import { requireAccountIdByName } from '../../db/lookups.js'
import { createManualEntry } from '../../journal/manualEntry.js'
import { buildIncomeTaxReturn, upsertTaxReturnInputs } from '../incomeTax.js'
import { buildTaxForecast } from '../forecast.js'

let tmp: string
let db: DataDb

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-yearincome-'))
  process.env.DATA_DIR = tmp
  db = new DbRouter().bookDb('u_yearincome')
  seedDataPlane(db)
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

/** 控除前の所得が income になる年度を作る（赤字は経費だけの年）。 */
function addYear(year: number, income: number, filingType: 'blue' | 'white' = 'blue'): number {
  const { id } = db
    .insert(fiscalYears)
    .values({
      startDate: `${year}-01-01`,
      endDate: `${year}-12-31`,
      status: 'open',
      filingType,
      createdAt: 'x',
    })
    .returning()
    .get()
  const account = (name: string) => requireAccountIdByName(db, name)
  const amount = Math.abs(income)
  createManualEntry(db, {
    entryDate: `${year}-06-01`,
    description: income > 0 ? '売上' : '仕入',
    status: 'confirmed',
    lines:
      income > 0
        ? [
            { side: 'debit', accountId: account('普通預金'), amount },
            { side: 'credit', accountId: account('売上高'), amount },
          ]
        : [
            { side: 'debit', accountId: account('消耗品費'), amount },
            { side: 'credit', accountId: account('普通預金'), amount },
          ],
  })
  return id
}

const slip = (over: Partial<Salary> = {}): Salary => ({
  payer: '架空商事',
  payerAddress: null,
  revenue: yen(2_320_500),
  withholding: yen(40_000),
  socialInsurance: yen(300_000),
  adjusted: false,
  ...over,
})
const losses = (fyId: number) => buildIncomeTaxReturn(db, fyId).losses

describe('前の年からの赤字', () => {
  it('帳簿の前の年度の赤字を引く: 2025年 −200万円 → 2026年の税額 174,000円', () => {
    addYear(2025, -2_000_000)
    const r = buildIncomeTaxReturn(db, addYear(2026, 5_900_000))
    expect(r.totalIncome).toBe(5_350_000) // 590万 − 青色控除55万
    expect(r.losses).toMatchObject({ used: 2_000_000, next: 0, lossForm: false })
    expect(r.losses.years.at(-1)).toEqual({
      year: 2025,
      amount: 2_000_000,
      used: 2_000_000,
      left: 0,
      source: 'book',
      booked: 2_000_000,
    })
    expect(r.incomeAfterLosses).toBe(3_350_000)
    expect(r.payable).toBe(174_000)
  })

  it('途中の年度で使った残りが、次の年度へ渡る', () => {
    addYear(2024, -3_000_000)
    const second = addYear(2025, 1_550_000) // 控除後 100万円
    const third = addYear(2026, 1_050_000) // 控除後 50万円
    expect(losses(second)).toMatchObject({ used: 1_000_000, next: 2_000_000, lossForm: true })
    expect(losses(third)).toMatchObject({ used: 500_000, next: 1_500_000 })
    expect(buildIncomeTaxReturn(db, second).payable).toBe(0)
  })

  it('赤字の年は税金が0円で、赤字を翌年へ繰り越す', () => {
    const r = buildIncomeTaxReturn(db, addYear(2026, -800_000))
    expect(r.losses).toMatchObject({ used: 0, next: 800_000, lossForm: true })
    expect(r).toMatchObject({ totalIncome: -800_000, taxableIncome: 0, payable: 0, refund: 0 })
  })

  it('白色申告の年の赤字は渡さない', () => {
    addYear(2025, -2_000_000, 'white')
    expect(losses(addYear(2026, 5_900_000))).toMatchObject({ used: 0, next: 0 })
  })

  it('入力した額が帳簿の計算より優先し、null で戻る', () => {
    addYear(2025, -2_000_000)
    const fyId = addYear(2026, 5_900_000)
    upsertTaxReturnInputs(db, fyId, { carriedLosses: { 2024: 700_000, 2025: 0 } })
    expect(losses(fyId).years).toEqual([
      { year: 2023, amount: 0, used: 0, left: 0, source: 'book', booked: 0 },
      { year: 2024, amount: 700_000, used: 700_000, left: 0, source: 'input', booked: 0 },
      { year: 2025, amount: 0, used: 0, left: 0, source: 'input', booked: 2_000_000 },
    ])
    upsertTaxReturnInputs(db, fyId, { carriedLosses: { 2025: null } })
    expect(losses(fyId).used).toBe(2_700_000)
    upsertTaxReturnInputs(db, fyId, { carriedLosses: { 2024: null } })
    expect(losses(fyId).used).toBe(2_000_000)
  })

  it('最初の年度に入力した赤字の残りも、次の年度へ渡る', () => {
    const first = addYear(2025, 1_050_000) // 控除後 50万円
    upsertTaxReturnInputs(db, first, { carriedLosses: { 2024: 1_200_000 } })
    expect(losses(first).years.map((y) => y.source)).toEqual([null, null, 'input'])
    expect(losses(addYear(2026, 5_900_000)).years).toContainEqual({
      year: 2024,
      amount: 700_000,
      used: 700_000,
      left: 0,
      source: 'book',
      booked: 700_000,
    })
  })

  it('3年より前の年や、マイナスの額は受け付けない', () => {
    const fyId = addYear(2026, 5_900_000)
    expect(() => upsertTaxReturnInputs(db, fyId, { carriedLosses: { 2022: 1 } })).toThrow(
      '2023年から2025年まで',
    )
    expect(() => upsertTaxReturnInputs(db, fyId, { carriedLosses: { 2026: 1 } })).toThrow(
      '2023年から2025年まで',
    )
    expect(() => upsertTaxReturnInputs(db, fyId, { carriedLosses: { 2025: -1 } })).toThrow('0以上')
  })
})

describe('給与', () => {
  it('源泉徴収票の額から所得を求め、社会保険料と源泉徴収税額も足す', () => {
    const fyId = addYear(2026, 3_050_000) // 控除後 250万円
    upsertTaxReturnInputs(db, fyId, { salaries: [slip()], socialInsurance: 100_000 })
    const r = buildIncomeTaxReturn(db, fyId)
    expect(r.salary).toMatchObject({
      revenue: 2_320_500,
      income: 1_544_000,
      withholding: 40_000,
      socialInsurance: 300_000,
    })
    expect(r.totalIncome).toBe(4_044_000)
    expect(r.withholding).toBe(40_000)
    expect(r.deductions.find((d) => d.key === 'socialInsurance')?.amount).toBe(400_000)
    // 4,044,000 − 1,040,000 − 400,000 = 2,604,000 → 162,900 ＋ 3,420 − 40,000 = 126,320
    expect(r.payable).toBe(126_300)
  })

  it('事業の赤字は、給与の所得から引いてから繰り越す', () => {
    const fyId = addYear(2026, -2_000_000)
    upsertTaxReturnInputs(db, fyId, { salaries: [slip()] })
    const r = buildIncomeTaxReturn(db, fyId)
    expect(r.totalIncome).toBe(-456_000)
    expect(r.losses.next).toBe(456_000)
    expect(r.refund).toBe(40_000)
  })

  it('2枚は支払金額を合計してから控除する', () => {
    const fyId = addYear(2026, 3_050_000)
    upsertTaxReturnInputs(db, fyId, {
      salaries: [
        slip({ revenue: yen(1_000_000), socialInsurance: yen(0) }),
        slip({ payer: ' 見本学園 ', payerAddress: ' ', revenue: yen(1_320_500) }),
      ],
    })
    const { salary } = buildIncomeTaxReturn(db, fyId)
    expect(salary.income).toBe(1_544_000)
    expect(salary.slips[1]).toMatchObject({ payer: '見本学園', payerAddress: null })
    upsertTaxReturnInputs(db, fyId, { salaries: [] })
    expect(buildIncomeTaxReturn(db, fyId).salary).toMatchObject({ income: 0, slips: [] })
  })

  it('読めない源泉徴収票は断る', () => {
    const fyId = addYear(2026, 3_050_000)
    const save = (over: Partial<Salary>) => () =>
      upsertTaxReturnInputs(db, fyId, { salaries: [slip(over)] })
    expect(save({ payer: ' ' })).toThrow('支払者の名前')
    expect(save({ revenue: yen(0) })).toThrow('支払金額')
    expect(save({ withholding: 1.5 as never })).toThrow('0以上の整数')
    expect(save({ withholding: yen(2_300_000) })).toThrow('支払金額を超えています')
    const old = addYear(2019, 1_000_000)
    expect(() => upsertTaxReturnInputs(db, old, { salaries: [slip()] })).toThrow(
      '2019年分の税制データがありません',
    )
  })
})

describe('年間の見込み', () => {
  it('給与と前の年からの赤字を入れて見込む。給与は年換算しない', () => {
    addYear(2025, -1_000_000)
    const fyId = addYear(2026, 3_050_000)
    upsertTaxReturnInputs(db, fyId, { salaries: [slip()] })
    const { projected, prepaid, atFiling } = buildTaxForecast(db, fyId, {
      now: new Date(2026, 5, 30),
    }) // 6か月 → 610万円
    // (610万 − 55万) ＋ 154.4万 − 100万 = 609.4万。基礎控除は引く前の709.4万で決まるので62万円、社会保険料30万円。
    expect(projected.taxableIncome).toBe(5_174_000)
    expect(prepaid).toBe(40_000)
    expect(atFiling.incomeTax.amount).toBe(
      projected.incomeTax - 40_000 - ((projected.incomeTax - 40_000) % 100),
    )
    // 事業税: 610万 − 赤字100万 − 290万 = 220万円の5%
    expect(projected.businessTax).toBe(110_000)
  })
})
