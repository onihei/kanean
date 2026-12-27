import { describe, expect, it } from 'vitest'
import type { MonthlyTrend, ProfitAndLoss, TrialBalance } from '../../api.js'
import {
  changeLines,
  plLines,
  sheetParts,
  trendBsLines,
  trendPlLines,
  trialLines,
  type StatementLine,
} from '../statement.js'

const find = (lines: readonly StatementLine[], label: string, kind?: StatementLine['kind']) =>
  lines.find((l) => l.label === label && (!kind || l.kind === kind))
const section = (...rows: [string, number][]) => ({
  rows: rows.map(([accountName, amount], i) => ({ accountId: i + 1, accountName, amount })),
  total: rows.reduce((s, [, n]) => s + n, 0),
})

describe('損益計算書の行', () => {
  const pl = (over: object = {}) =>
    ({
      sales: section(['売上高', 1000]),
      costOfSales: section(),
      expenses: section(['通信費', 200], ['会議費', 100]),
      otherIncome: section(),
      grossProfit: 1000,
      netIncome: 700,
      ...over,
    }) as unknown as ProfitAndLoss

  it('使っていない売上原価と繰戻額等は出さない', () => {
    const labels = plLines(pl()).map((l) => l.label)
    expect(labels).not.toContain('売上総利益')
    expect(labels).not.toContain('繰戻額等')
    expect(
      plLines(pl({ costOfSales: section(['仕入金額', 300]), grossProfit: 700 })).map(
        (l) => l.label,
      ),
    ).toContain('売上総利益')
  })

  it('売上に対する割合を添える。売上が無ければ空欄', () => {
    expect(find(plLines(pl()), '通信費')?.values).toEqual([200, 20])
    expect(find(plLines(pl({ sales: section() })), '通信費')?.values).toEqual([200, null])
  })
})

describe('残高試算表の行', () => {
  const row = (
    section: string,
    accountName: string,
    balance: number,
    debit: number,
    credit: number,
    contra = false,
  ) => ({ accountId: 1, accountName, section, contra, opening: 0, debit, credit, balance })
  const tb = {
    rows: [
      row('流動資産', '普通預金', 900, 1100, 200),
      row('事業主貸', '事業主貸', 100, 100, 0),
      row('資本', '元入金', 300, 0, 300),
      row('売上', '売上高', 1000, 0, 1000),
      row('売上', '売上値引・返品', 100, 100, 0, true),
      row('経費', '通信費', 200, 200, 0),
    ],
    totalDebit: 1500,
    totalCredit: 1500,
  } as unknown as TrialBalance

  it('控除の科目は引いて足し、資産と負債・資本（所得を含む）が一致する', () => {
    const lines = trialLines(tb)
    expect(find(lines, '売上値引・返品')?.values?.[3]).toBe(-100)
    expect(find(lines, '売上 計')?.values?.[3]).toBe(900)
    expect(find(lines, '資産 合計')?.values?.[3]).toBe(1000)
    expect(find(lines, '負債・資本 合計')?.values?.[3]).toBe(1000)
    expect(lines.at(-1)).toEqual({
      kind: 'total',
      label: '借方・貸方 合計',
      values: [null, 1500, 1500, null, null],
    })
  })

  it('区分と同じ名前の科目だけなら1行で済ませる', () => {
    expect(trialLines(tb).filter((l) => l.label.startsWith('事業主貸'))).toHaveLength(1)
  })
})

describe('推移表の行', () => {
  const months = ['2026-01', '2026-02', '2026-03']
  const row = (
    section: string,
    reportType: 'BS' | 'PL',
    accountName: string,
    opening: number,
    monthly: number[],
  ) => ({
    accountId: 1,
    accountName,
    section,
    reportType,
    opening,
    monthly,
    total: monthly.reduce((a, b) => a + b, 0),
  })
  const trend = {
    months,
    lastMonth: '2026-02',
    rows: [
      row('流動資産', 'BS', '現金', 100, [400, 600, 600]),
      row('資本', 'BS', '元入金', 100, [100, 100, 100]),
      row('売上', 'PL', '売上高', 0, [400, 300, 0]),
      row('経費', 'PL', '通信費', 0, [100, 100, 0]),
    ],
  } as unknown as MonthlyTrend

  it('記帳していない先の月は空欄にし、合計は出す', () => {
    expect(find(trendPlLines(trend), '売上高')?.values).toEqual([400, 300, null, 700])
    expect(trendPlLines(trend).at(-1)?.values).toEqual([300, 200, null, 500])
  })

  it('貸借は、その月までの所得を足して左右が一致する', () => {
    const lines = trendBsLines(trend)
    expect(find(lines, '資産 合計')?.values).toEqual([100, 400, 600, null])
    expect(lines.at(-1)?.values).toEqual([100, 400, 600, null])
  })

  it('前の月との差は、比べる月が無い月と記帳していない先の月を空欄にし、変わらない科目も空欄にする', () => {
    const pl = changeLines(trendPlLines(trend), 'pl')
    expect(find(pl, '売上高')?.values).toEqual([null, -100, null])
    expect(find(pl, '通信費')?.values).toEqual([null, null, null])
    expect(find(pl, '経費 計')?.values).toEqual([null, 0, null])
    const bs = changeLines(trendBsLines(trend), 'bs')
    expect(find(bs, '現金')?.values).toEqual([300, 200, null])
    expect(bs.at(-1)?.values).toEqual([300, 200, null])
  })
})

describe('紙でのページの分け方', () => {
  const lines = (...sizes: number[]): StatementLine[] =>
    sizes.flatMap((n, i) => [
      { kind: 'section' as const, label: `区分${i}` },
      ...Array.from({ length: n }, (_, k) => ({ kind: 'account' as const, label: `科目${k}` })),
      { kind: 'subtotal' as const, label: '計' },
    ])

  it('区分の途中では分けない。1枚に近い長さの区分は、分かれてもよい', () => {
    expect(sheetParts(lines(3, 20), 40)).toEqual([
      { from: 0, to: 5, page: 'keep' },
      { from: 5, to: 27, page: undefined },
    ])
  })

  it('1枚に収まらないときだけ、話の変わる行から次のページにする', () => {
    const [assets, funding] = [lines(3), lines(4)]
    const both = [...assets, { ...funding[0], turn: true }, ...funding.slice(1)]
    expect(sheetParts(both, 40).map((p) => p.page)).toEqual(['keep', 'keep'])
    expect(sheetParts(both, 10).map((p) => p.page)).toEqual(['keep', 'turn'])
  })

  it('左右の高さをそろえる表は分けない', () => {
    expect(sheetParts([...lines(3), { kind: 'filler', label: '' }], 4)).toEqual([
      { from: 0, to: 6 },
    ])
  })
})
