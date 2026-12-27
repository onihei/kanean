import { describe, expect, it } from 'vitest'
import { yen } from '../money.js'
import {
  explainWithheld,
  grossBeforeWithholding,
  rewardWithholding,
  withheldSaleEntries,
} from '../withholding.js'

describe('報酬の源泉徴収税額（10.21% / 20.42%）', () => {
  it.each([
    [0, 0],
    [50_000, 5_105],
    [100_000, 10_210],
    [1_000_000, 102_100],
    [1_500_000, 204_200],
    [2_000_000, 306_300],
  ])('%d円のとき %d円', (base, expected) => expect(rewardWithholding(yen(base))).toBe(expected))
})

describe('売上と入金の差を、源泉徴収税額と振込手数料に分ける', () => {
  it.each([
    [
      '消費税を分けた請求（税抜 50,000円の 10.21%）',
      55_000,
      49_895,
      { withholding: 5_105, fee: 0 },
    ],
    [
      '消費税を分けない請求（税込 55,000円の 10.21%）',
      55_000,
      49_385,
      { withholding: 5_615, fee: 0 },
    ],
    ['手数料 440円も引かれた', 55_000, 49_455, { withholding: 5_105, fee: 440 }],
    ['端数処理が1円違う', 55_000, 49_894, { withholding: 5_106, fee: 0 }],
    ['100万円を超える', 2_200_000, 1_893_700, { withholding: 306_300, fee: 0 }],
  ])('%s', (_, gross, received, expected) =>
    expect(explainWithheld(yen(gross), yen(received))).toEqual(expected),
  )
  it('どちらの計算とも合わない差は、源泉徴収とみなさない', () => {
    expect(explainWithheld(yen(55_000), yen(55_000))).toBeNull()
    expect(explainWithheld(yen(55_000), yen(40_000))).toBeNull()
  })
})

describe('入金額から、源泉徴収される前の売上を割り出す', () => {
  it.each([
    [49_895, { gross: 55_000, withholding: 5_105 }],
    [89_790, { gross: 100_000, withholding: 10_210 }],
    [99_790, { gross: 110_000, withholding: 10_210 }],
    [1_893_700, { gross: 2_200_000, withholding: 306_300 }],
  ])('%d円', (received, expected) =>
    expect(grossBeforeWithholding(yen(received), 1000)).toEqual(expected),
  )
  it('源泉徴収されていない、きりのよい入金には答えない', () => {
    for (const received of [55_000, 110_000, 330_000, 109_560, 1_100_000])
      expect(grossBeforeWithholding(yen(received), 1000)).toBeNull()
  })
  it('もとの額がきりのよい数なら、どの額でも元に戻せる', () => {
    for (let base = 1000; base <= 3_000_000; base += 1000) {
      const gross = base * 1.1
      expect(
        grossBeforeWithholding(yen(Math.round(gross) - rewardWithholding(yen(base))), 1000)?.gross,
      ).toBe(Math.round(gross))
    }
  })
})

describe('源泉徴収された売上の仕訳', () => {
  const total = (lines: { side: string; amount: number }[], side: string) =>
    lines.filter((l) => l.side === side).reduce((s, l) => s + l.amount, 0)

  it('終えた日に入金されたら、売上・源泉・手数料を1つの仕訳に入れる', () => {
    const { sale, deposit } = withheldSaleEntries({
      gross: 100_000,
      withholding: 10_210,
      fee: 440,
      finishedEarlier: false,
    })
    expect(sale).toBeNull()
    expect(deposit.map((l) => [l.side, l.role, l.amount])).toEqual([
      ['debit', 'deposit', 89_350],
      ['credit', 'sale', 100_000],
      ['debit', 'withheld', 10_210],
      ['debit', 'fee', 440],
    ])
  })

  it('先に仕事を終えていたら、売上は売掛金で立て、入金で消す', () => {
    const { sale, deposit } = withheldSaleEntries({
      gross: 100_000,
      withholding: 10_210,
      fee: 0,
      finishedEarlier: true,
    })
    expect(sale!.map((l) => [l.side, l.role, l.amount])).toEqual([
      ['debit', 'receivable', 89_790],
      ['credit', 'sale', 100_000],
      ['debit', 'withheld', 10_210],
    ])
    expect(deposit.map((l) => [l.side, l.role, l.amount])).toEqual([
      ['debit', 'deposit', 89_790],
      ['credit', 'receivable', 89_790],
    ])
    for (const lines of [sale!, deposit]) expect(total(lines, 'debit')).toBe(total(lines, 'credit'))
  })
})
