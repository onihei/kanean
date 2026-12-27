import { describe, it, expect } from 'vitest'
import { yen } from '@kanean/shared'
import {
  annualizeIncome,
  estimateResidentTax,
  estimateBusinessTax,
  estimateDonationLimit,
  nextYearPrepayment,
} from '../forecast.js'

describe('annualizeIncome — 期中実績の年換算（×12/経過月・floor）', () => {
  it('6ヶ月で300万 → 600万（×2）', () => {
    expect(annualizeIncome(yen(3_000_000), 6)).toBe(6_000_000)
  })

  it('12ヶ月は恒等（×12/12）', () => {
    expect(annualizeIncome(yen(4_450_000), 12)).toBe(4_450_000)
  })

  it('端数は floor（100万×12/7 = 1,714,285.71… → 1,714,285）', () => {
    expect(annualizeIncome(yen(1_000_000), 7)).toBe(1_714_285)
  })

  it('0円は0・赤字（負値）もそのまま年換算する', () => {
    expect(annualizeIncome(yen(0), 3)).toBe(0)
    expect(annualizeIncome(yen(-300_000), 6)).toBe(-600_000)
  })

  it('経過月 0・12超・非整数は RangeError（黙って入力どおり返さない）', () => {
    expect(() => annualizeIncome(yen(1_000_000), 0)).toThrow(RangeError)
    expect(() => annualizeIncome(yen(1_000_000), 13)).toThrow(RangeError)
    expect(() => annualizeIncome(yen(1_000_000), 6.5)).toThrow(RangeError)
    expect(() => annualizeIncome(yen(1_000_000), -1)).toThrow(RangeError)
  })
})

describe('estimateResidentTax — 住民税概算（所得割10%＋均等割5,000円）', () => {
  const of = (totalIncome: number, otherDeductions = 0) =>
    estimateResidentTax({
      year: 2026,
      totalIncome: yen(totalIncome),
      otherDeductions: yen(otherDeductions),
    })

  it('基礎控除は住民税の43万円で計算する（所得税の104万円ではない）', () => {
    // 4,000,000 − 600,000 − 430,000 ＝ 2,970,000 → 所得割 297,000 ＋ 均等割 5,000
    expect(of(4_000_000, 600_000)).toEqual({
      taxableIncome: 2_970_000,
      incomeLevy: 297_000,
      total: 302_000,
    })
  })

  it('課税所得は千円未満切捨て', () => {
    expect(of(1_430_999).taxableIncome).toBe(1_000_000)
  })

  it('課税所得0以下は0（均等割も課さない＝非課税とみなす）', () => {
    expect(of(430_000).total).toBe(0)
    expect(of(430_999).total).toBe(0)
    expect(of(-500_000).total).toBe(0)
  })
})

describe('estimateDonationLimit — ふるさと納税の上限の目安', () => {
  it('所得割297,000円・所得税率10% → 所得割×20%÷(90%−10.21%)＋2,000（千円未満切捨て）', () => {
    // 59,400 ÷ 0.7979 ＝ 74,445 → ＋2,000 ＝ 76,445 → 76,000
    expect(estimateDonationLimit(yen(297_000), yen(2_360_000))).toBe(76_000)
  })
  it('所得税率33%: 所得割1,000,000円 → 200,000 ÷ (0.9 − 0.33693) ＋ 2,000', () => {
    expect(estimateDonationLimit(yen(1_000_000), yen(10_000_000))).toBe(357_000)
  })
  it('所得割が無ければ0', () => {
    expect(estimateDonationLimit(yen(0), yen(0))).toBe(0)
  })
})

describe('ふるさと納税は、住民税では税額から引く', () => {
  const resident = (amount: number) =>
    estimateResidentTax({
      year: 2026,
      totalIncome: yen(4_000_000),
      otherDeductions: yen(600_000),
      donation: { amount: yen(amount), incomeTaxTaxable: yen(2_360_000) },
    })

  it('上限までなら、所得税で戻る分と合わせて自己負担が2,000円になる', () => {
    // 74,000 × 10% ＝ 7,400、74,000 × 79.79% ＝ 59,044（所得割の20% ＝ 59,400 以内）
    // 所得割 297,000 − 7,400 − 59,044 ＝ 230,556 → 100円未満を切り捨てて 230,500
    expect(resident(76_000)).toEqual({
      taxableIncome: 2_970_000,
      incomeLevy: 297_000,
      total: 230_500 + 5_000,
    })
    // 所得税で戻る 74,000 × 10.21% ＝ 7,555 と合わせて 73,999
    expect(7_400 + 59_044 + 7_555).toBe(73_999)
  })
  it('特例分は所得割の20%で頭打ちになる', () => {
    expect(resident(200_000).total).toBe(302_000 - 19_800 - 59_400)
  })
  it('2,000円までは引かない', () => {
    expect(resident(2_000).total).toBe(302_000)
  })
})

describe('nextYearPrepayment — 翌年の予定納税', () => {
  it('申告納税額の3分の1ずつ（100円未満切捨て）。15万円未満なら無い', () => {
    expect(nextYearPrepayment(yen(727_600))).toBe(242_500)
    expect(nextYearPrepayment(yen(150_000))).toBe(50_000)
    expect(nextYearPrepayment(yen(149_999))).toBe(0)
    expect(nextYearPrepayment(yen(-10_210))).toBe(0)
  })
})

describe('annualizeIncome — 年の途中から事業をしている年', () => {
  it('開業した月から12月までに延ばす', () => {
    expect(annualizeIncome(yen(200_000), 2, 3)).toBe(300_000)
    expect(() => annualizeIncome(yen(200_000), 4, 3)).toThrow(RangeError)
  })
})

describe('estimateBusinessTax — 個人事業税概算（事業主控除290万・既定5%）', () => {
  it('290万ちょうど・以下は0（0円・負値含む）', () => {
    expect(estimateBusinessTax(yen(2_900_000))).toBe(0)
    expect(estimateBusinessTax(yen(0))).toBe(0)
    expect(estimateBusinessTax(yen(-1_000_000))).toBe(0)
  })

  it('100円未満は切り捨てる: 2,901,999 → 0（99円）、2,902,000 → 100', () => {
    expect(estimateBusinessTax(yen(2_901_999))).toBe(0)
    expect(estimateBusinessTax(yen(2_902_000))).toBe(100)
  })

  it('390万 → 50,000（(390万−290万)×5%）', () => {
    expect(estimateBusinessTax(yen(3_900_000))).toBe(50_000)
  })

  // 東京都の事業主控除の表: 1か月 242,000・5か月 1,209,000・9か月 2,175,000（千円未満は切上げ）
  it('年の途中で開業した年は、事業主控除が月割りになる', () => {
    expect([1, 3, 5, 9].map((months) => estimateBusinessTax(yen(3_242_000), months))).toEqual([
      150_000, 125_800, 101_600, 53_300,
    ])
  })
})
