import { describe, it, expect } from 'vitest'
import { yen } from '@kanean/shared'
import {
  casualtyLossDeduction,
  dependentsDeduction,
  donationDeduction,
  earthquakeInsuranceDeduction,
  lifeInsuranceDeduction,
  medicalDeduction,
  resolveDeductions,
  specificRelativesDeduction,
  spouseDeduction,
  studentDisabilityDeduction,
  widowSingleParentDeduction,
} from '../deductions.js'

/** 期待値の出典: 国税庁「令和8年分 確定申告の手引き」の設例と計算欄。 */

const NO_LIFE = {
  newGeneral: 0,
  oldGeneral: 0,
  newPension: 0,
  oldPension: 0,
  medicalCare: 0,
  hasChildUnder23: false,
}

describe('lifeInsuranceDeduction — 生命保険料控除', () => {
  it('設例①: 新・一般 204,000円、23歳未満の扶養親族あり → 60,000円', () => {
    expect(
      lifeInsuranceDeduction(2026, { ...NO_LIFE, newGeneral: 204_000, hasChildUnder23: true })
        .amount,
    ).toBe(60_000)
  })
  it('設例②: 旧一般24,000・旧年金102,000・新一般37,000・介護医療82,000 → 上限の120,000円', () => {
    const w = {
      ...NO_LIFE,
      oldGeneral: 24_000,
      oldPension: 102_000,
      newGeneral: 37_000,
      medicalCare: 82_000,
    }
    expect(lifeInsuranceDeduction(2026, w).amount).toBe(120_000)
  })
  it('旧契約だけの方が有利なら旧だけで計算する（新旧合算は4万円が上限、旧だけなら5万円）', () => {
    expect(
      lifeInsuranceDeduction(2026, { ...NO_LIFE, newGeneral: 10_000, oldGeneral: 120_000 }).amount,
    ).toBe(50_000)
  })
  it('段階の境目と端数切上げ', () => {
    const of = (newGeneral: number) =>
      lifeInsuranceDeduction(2026, { ...NO_LIFE, newGeneral }).amount
    expect(of(20_000)).toBe(20_000)
    expect(of(20_001)).toBe(20_001) // 20,001×0.5＋10,000＝20,000.5 → 切上げ
    expect(of(40_000)).toBe(30_000)
    expect(of(80_000)).toBe(40_000)
    expect(of(500_000)).toBe(40_000)
  })
  it('23歳未満の特例は令和8・9年分だけ', () => {
    const w = { ...NO_LIFE, newGeneral: 204_000, hasChildUnder23: true }
    expect(lifeInsuranceDeduction(2025, w).amount).toBe(40_000)
    expect(lifeInsuranceDeduction(2027, w).amount).toBe(60_000)
    expect(lifeInsuranceDeduction(2028, w).amount).toBe(40_000)
  })
})

describe('earthquakeInsuranceDeduction — 地震保険料控除', () => {
  it('設例: 地震保険料 25,000円 → 25,000円', () => {
    expect(earthquakeInsuranceDeduction({ earthquake: 25_000, oldLongTerm: 0 }).amount).toBe(25_000)
  })
  it('地震5万円・旧長期1万5千円・合計5万円の上限', () => {
    expect(earthquakeInsuranceDeduction({ earthquake: 80_000, oldLongTerm: 0 }).amount).toBe(50_000)
    expect(earthquakeInsuranceDeduction({ earthquake: 0, oldLongTerm: 10_000 }).amount).toBe(10_000)
    expect(earthquakeInsuranceDeduction({ earthquake: 0, oldLongTerm: 30_000 }).amount).toBe(15_000)
    expect(earthquakeInsuranceDeduction({ earthquake: 45_000, oldLongTerm: 30_000 }).amount).toBe(
      50_000,
    )
  })
})

describe('人に関する控除', () => {
  it('ひとり親35万円・寡婦27万円・合計所得500万円超は対象外', () => {
    expect(
      widowSingleParentDeduction(2026, yen(5_000_000), { status: 'single_parent' }).amount,
    ).toBe(350_000)
    expect(widowSingleParentDeduction(2026, yen(5_000_000), { status: 'widow' }).amount).toBe(
      270_000,
    )
    const over = widowSingleParentDeduction(2026, yen(5_000_001), { status: 'widow' })
    expect(over.amount).toBe(0)
    expect(over.note).toContain('500万円')
  })
  it('障害者 27/40/75万円、勤労学生は所得制限を超えると障害者分だけ残る', () => {
    const w = { student: true, general: 1, special: 1, cohabitingSpecial: 1 }
    expect(studentDisabilityDeduction(2026, yen(890_000), w).amount).toBe(
      270_000 + 400_000 + 750_000 + 270_000,
    )
    const over = studentDisabilityDeduction(2026, yen(890_001), w)
    expect(over.amount).toBe(270_000 + 400_000 + 750_000)
    expect(over.note).toContain('89万円')
  })
  it('配偶者控除: 本人の所得3段階と70歳以上', () => {
    const of = (own: number, income: number, elderly = false) =>
      spouseDeduction(2026, yen(own), { income, elderly })
    expect(of(9_000_000, 620_000)).toMatchObject({ amount: 380_000, special: false })
    expect(of(9_000_001, 0).amount).toBe(260_000)
    expect(of(9_500_001, 0).amount).toBe(130_000)
    expect(of(9_000_000, 0, true).amount).toBe(480_000)
    expect(of(10_000_001, 0).amount).toBe(0)
  })
  it('配偶者特別控除: 62万円超〜133万円以下', () => {
    const of = (own: number, income: number) =>
      spouseDeduction(2026, yen(own), { income, elderly: false })
    expect(of(5_000_000, 620_001)).toMatchObject({ amount: 380_000, special: true })
    expect(of(5_000_000, 950_001).amount).toBe(360_000)
    expect(of(9_200_000, 1_100_000).amount).toBe(180_000)
    expect(of(9_800_000, 1_330_000).amount).toBe(10_000)
    expect(of(5_000_000, 1_330_001).amount).toBe(0)
  })
  it('扶養控除の人数計算', () => {
    expect(
      dependentsDeduction({ general: 1, specific: 1, elderlyCohabiting: 1, elderlyOther: 1 })
        .amount,
    ).toBe(2_070_000)
  })
  it('特定親族特別控除: 段階と、上限以下は扶養控除へ案内する', () => {
    const of = (...incomes: number[]) => specificRelativesDeduction(2026, { incomes })
    expect(of(850_000).amount).toBe(630_000)
    expect(of(850_001).amount).toBe(610_000)
    expect(of(1_230_000).amount).toBe(30_000)
    expect(of(1_230_001).amount).toBe(0)
    expect(of(900_000, 1_000_000).amount).toBe(610_000 + 410_000)
    const low = of(620_000)
    expect(low.amount).toBe(0)
    expect(low.note).toContain('扶養控除')
    expect(specificRelativesDeduction(2024, { incomes: [900_000] }).amount).toBe(0)
  })
})

describe('支出に関する控除', () => {
  it('雑損控除の設例: 損害580万・補塡480万・所得845万400円・災害関連28万 → 230,000円', () => {
    const w = { loss: 5_800_000, reimbursed: 4_800_000, disasterRelated: 280_000 }
    expect(casualtyLossDeduction(yen(8_450_400), w).amount).toBe(230_000)
  })
  it('寄附金控除の設例: 寄附265,000円・所得845万400円 → 263,000円', () => {
    expect(donationDeduction(yen(8_450_400), { furusato: 200_000, other: 65_000 }).amount).toBe(
      263_000,
    )
  })
  it('寄附金は合計所得金額の40%まで', () => {
    const r = donationDeduction(yen(1_000_000), { furusato: 500_000, other: 0 })
    expect(r.amount).toBe(398_000)
    expect(r.note).toContain('40%')
  })
  it('医療費控除: 所得200万円未満は所得の5%、以上は10万円が足切り', () => {
    const of = (income: number, paid: number, reimbursed = 0) =>
      medicalDeduction(yen(income), { paid, reimbursed, selfMedication: false })
    expect(of(5_000_000, 250_000, 30_000).amount).toBe(120_000)
    expect(of(1_500_000, 250_000).amount).toBe(175_000)
    expect(of(5_000_000, 90_000).amount).toBe(0)
    expect(of(5_000_000, 90_000).note).toContain('100,000円')
    expect(of(50_000_000, 5_000_000).amount).toBe(2_000_000) // 上限200万円
    expect(of(-100_000, 50_000).amount).toBe(50_000) // 赤字なら足切り0
  })
  it('セルフメディケーション税制: 1万2千円を超える分・上限8万8千円', () => {
    const of = (paid: number) =>
      medicalDeduction(yen(5_000_000), { paid, reimbursed: 0, selfMedication: true }).amount
    expect(of(12_000)).toBe(0)
    expect(of(50_000)).toBe(38_000)
    expect(of(200_000)).toBe(88_000)
  })
})

describe('resolveDeductions — 第一表の控除欄', () => {
  it('印字順に並び、基礎控除は自動・計算欄は直接入力より優先する', () => {
    const boxes = resolveDeductions({
      year: 2026,
      totalIncome: yen(4_000_000),
      manual: { socialInsurance: 600_000, medical: 999_999 },
      worksheet: { medical: { paid: 300_000, reimbursed: 0, selfMedication: false } },
    })
    expect(boxes.map((b) => b.key)).toEqual([
      'socialInsurance',
      'smallBusinessMutualAid',
      'lifeInsurance',
      'earthquakeInsurance',
      'widowSingleParent',
      'studentDisability',
      'spouse',
      'dependents',
      'specificRelatives',
      'basic',
      'casualtyLoss',
      'medical',
      'donation',
      'other',
    ])
    const by = Object.fromEntries(boxes.map((b) => [b.key, b]))
    expect(by.basic).toMatchObject({ amount: 1_040_000, source: 'auto', box: '㉕' })
    expect(by.socialInsurance).toMatchObject({ amount: 600_000, source: 'manual' })
    expect(by.medical).toMatchObject({ amount: 200_000, source: 'worksheet' })
    expect(by.donation).toMatchObject({ amount: 0, source: 'manual' })
  })
})
