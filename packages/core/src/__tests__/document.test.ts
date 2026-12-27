import { describe, expect, it } from 'vitest'
import { documentTotals, type DocumentAmountLine } from '../document.js'

const line = (
  amount: number,
  taxRate: DocumentAmountLine['taxRate'] = 10,
  withholding = false,
): DocumentAmountLine => ({ amount, taxRate, withholding })

describe('documentTotals', () => {
  it('消費税は、税率ごとに合計してから1回だけ端数を切り捨てる', () => {
    // 行ごとに切り捨てると 10% は 33+33+33=99円になる
    const t = documentTotals([line(333), line(333), line(333), line(125, 8)])
    expect(t).toEqual({
      subtotal: 1_124,
      rates: [
        { rate: 10, net: 999, tax: 99 },
        { rate: 8, net: 125, tax: 10 },
      ],
      taxTotal: 109,
      total: 1_233,
      withholdingTotal: 0,
      receivable: 1_233,
    })
    expect(documentTotals([line(335), line(335), line(335)]).taxTotal).toBe(100) // 行ごとなら 99円
  })

  it('源泉徴収は、対象の行の税抜額にだけかけて、差し引いた額を請求する', () => {
    const t = documentTotals([line(100_000, 10, true), line(5_000)])
    expect(t).toMatchObject({ total: 115_500, withholdingTotal: 10_210, receivable: 105_290 })
  })

  it('100万円を超える部分は 20.42%', () => {
    expect(documentTotals([line(1_500_000, 10, true)]).withholdingTotal).toBe(102_100 + 102_100)
  })

  it('値引きは、同じ税率の売上から引いてから税を計算する', () => {
    const t = documentTotals([line(100_000, 10, true), line(-10_000, 10, true), line(1_000, 8)])
    expect(t.rates).toEqual([
      { rate: 10, net: 90_000, tax: 9_000 },
      { rate: 8, net: 1_000, tax: 80 },
    ])
    expect(t.withholdingTotal).toBe(9_189)
  })

  it('飲食料品の 1% と、消費税をつけない行（輸出免税・対象外）', () => {
    const t = documentTotals([line(20_000, 1), line(3_000, null), line(50_000, 0)])
    expect(t.rates).toEqual([
      { rate: 1, net: 20_000, tax: 200 },
      { rate: 0, net: 50_000, tax: 0 },
      { rate: null, net: 3_000, tax: 0 },
    ])
    expect(t).toMatchObject({ taxTotal: 200, total: 73_200 })
  })

  it('まだ何も入れていない書類は 0円', () => {
    expect(documentTotals([line(0)])).toEqual({
      subtotal: 0,
      rates: [],
      taxTotal: 0,
      total: 0,
      withholdingTotal: 0,
      receivable: 0,
    })
  })
})
