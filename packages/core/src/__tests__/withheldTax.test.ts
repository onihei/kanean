import { describe, expect, it } from 'vitest'
import {
  attributeWithholding,
  type ReceivableMove,
  type WithholdingInput,
  type WithholdingYear,
} from '../withheldTax.js'

/** 支払者 7 の補助科目。 */
const KEY = 70
const PAYER = 7

const sale = (entryId: number, amount: number): ReceivableMove => ({
  entryId,
  key: KEY,
  payer: PAYER,
  side: 'debit',
  amount,
})
const paid = (entryId: number, amount: number): ReceivableMove => ({
  ...sale(entryId, amount),
  side: 'credit',
})
/** 入金で引かれた源泉徴収。 */
const cut = (entryId: number, withheld: number) => ({ entryId, payer: PAYER, withheld, sales: 0 })
const year = (
  receivables: ReceivableMove[],
  withheld: WithholdingYear['withheld'],
): WithholdingYear => ({ receivables, withheld })
const attribute = (input: Partial<WithholdingInput> & Pick<WithholdingInput, 'year'>) =>
  attributeWithholding({ opening: new Map(), next: null, links: [], ...input })

describe('源泉徴収を、売上の年に付ける', () => {
  it('売上と同じ仕訳の源泉徴収は、その年の分', () => {
    const r = attribute({
      year: year([], [{ entryId: 1, payer: PAYER, withheld: 10_210, sales: 110_000 }]),
    })
    expect(r).toMatchObject({
      rows: [{ payer: PAYER, revenue: 110_000, withholding: 10_210 }],
      prior: 0,
      later: 0,
      unpaid: 0,
      expected: [],
    })
  })

  it('入金で引かれた分は、去年の売上なら入れず、翌年の入金で引かれた分を入れる', () => {
    // 毎月 165,000 を月末に売上へ、翌月に源泉 15,315 を引かれて入金。1月の入金は去年の12月分。
    const months = Array.from({ length: 12 }, (_, i) => i + 1)
    const moves = months.flatMap((m) => [paid(100 + m, 165_000), sale(m, 165_000)])
    const input = {
      opening: new Map([[KEY, 165_000]]),
      year: year(
        moves,
        months.map((m) => cut(100 + m, 15_315)),
      ),
    }

    const before = attribute(input)
    expect(before.rows).toEqual([{ payer: PAYER, revenue: 165_000 * 11, withholding: 15_315 * 11 }])
    expect(before).toMatchObject({ prior: 15_315, later: 0 })
    // 12月の売上は、入金を待っている
    expect(before.expected).toEqual([
      { entryId: 12, payer: PAYER, receivable: 165_000, withholding: 15_315 },
    ])

    const after = attribute({
      ...input,
      next: year([paid(201, 165_000), sale(13, 165_000)], [cut(201, 15_315)]),
    })
    expect(after.rows).toEqual([{ payer: PAYER, revenue: 1_980_000, withholding: 183_780 }])
    expect(after).toMatchObject({ prior: 15_315, later: 15_315, expected: [] })
  })

  it('1回の入金に去年と今年の売上が混ざっていれば、額で分ける', () => {
    const r = attribute({
      opening: new Map([[KEY, 110_000]]),
      year: year([sale(1, 220_000), paid(2, 330_000)], [cut(2, 30_630)]),
    })
    expect(r).toMatchObject({ prior: 10_210, rows: [{ revenue: 220_000, withholding: 20_420 }] })
  })

  it('請求書と結び付いた入金は、古い売上が残っていても、その請求書の売上の分', () => {
    const input = {
      opening: new Map([[KEY, 55_000]]),
      year: year([sale(1, 165_000), paid(2, 165_000)], [cut(2, 15_315)]),
    }
    expect(attribute(input).prior).toBe(5_105)
    expect(attribute({ ...input, links: [{ paymentId: 2, saleId: 1 }] })).toMatchObject({
      prior: 0,
      rows: [{ revenue: 165_000, withholding: 15_315 }],
    })
    // 去年の請求書の入金
    expect(attribute({ ...input, links: [{ paymentId: 2, saleId: 999 }] }).prior).toBe(5_105)
  })

  it('翌年の請求書の入金は、この年の売上に当てない', () => {
    const next = year([sale(3, 165_000), paid(4, 165_000)], [cut(4, 15_315)])
    expect(
      attribute({ year: year([sale(1, 165_000)], []), next, links: [{ paymentId: 4, saleId: 3 }] }),
    ).toMatchObject({ rows: [], later: 0 })
  })

  it('終えた日に源泉徴収も立てた売上は、入金がまだの分を数える', () => {
    const accrued = [{ entryId: 1, payer: PAYER, withheld: 5_105, sales: 55_000 }]
    expect(attribute({ year: year([sale(1, 49_895)], accrued) })).toMatchObject({
      rows: [{ revenue: 55_000, withholding: 5_105 }],
      unpaid: 5_105,
      expected: [],
    })
    expect(
      attribute({ year: year([sale(1, 49_895)], accrued), next: year([paid(2, 49_895)], []) })
        .unpaid,
    ).toBe(0)
  })

  it('入金のときに売上にしてきた支払者の、年末の売掛金も知らせる', () => {
    const booked = { entryId: 1, payer: PAYER, withheld: 10_210, sales: 110_000 }
    expect(attribute({ year: year([sale(2, 165_000)], [booked]) }).expected).toEqual([
      { entryId: 2, payer: PAYER, receivable: 165_000, withholding: 15_315 },
    ])
  })

  it('源泉徴収をしたことのない支払者の入金待ちは、知らせない', () => {
    expect(
      attribute({ year: year([sale(1, 165_000), paid(2, 165_000), sale(3, 165_000)], []) })
        .expected,
    ).toEqual([])
  })

  it('税込の額にかけている支払者は、これからの分も同じ計算にする', () => {
    const r = attribute({
      year: year([sale(1, 30_000), paid(2, 30_000), sale(3, 50_000)], [cut(2, 3_063)]),
    })
    expect(r.expected).toEqual([
      { entryId: 3, payer: PAYER, receivable: 50_000, withholding: 5_105 },
    ])
  })
})
