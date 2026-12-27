import { describe, expect, it } from 'vitest'
import type { EntryView } from '../../api.js'
import { ALL_ENTRIES, fixedElsewhere, toFilter, usedAccounts } from '../journal.js'

type Line = [
  side: 'debit' | 'credit',
  accountId: number,
  accountName: string,
  amount: number,
  sub?: [number, string],
]
const entry = (id: number, ...lines: Line[]): EntryView =>
  ({
    id,
    lines: lines.map(([side, accountId, accountName, amount, sub]) => ({
      side,
      accountId,
      accountName,
      amount,
      subAccountId: sub?.[0] ?? null,
      subAccountName: sub?.[1] ?? null,
    })),
  }) as unknown as EntryView

describe('仕訳帳の条件', () => {
  it('月・科目・取引先を、一覧の絞り込みにする', () => {
    expect(
      toFilter({ ...ALL_ENTRIES, month: '2026-02', account: '12/34', counterpartyId: 'none' }),
    ).toMatchObject({
      from: '2026-02-01',
      to: '2026-02-28',
      accountId: 12,
      subAccountId: 34,
      counterpartyId: 'none',
    })
    expect(toFilter({ ...ALL_ENTRIES, account: '12' })).toMatchObject({
      accountId: 12,
      subAccountId: null,
    })
  })
})

describe('まとめて直す仕訳', () => {
  it('ほかの画面で入れた仕訳は、理由を付けて選べなくする', () => {
    expect(fixedElsewhere({ source: 'import', payment: false })).toBeNull()
    expect(fixedElsewhere({ source: 'depreciation', payment: false })).toContain('固定資産の画面')
    expect(fixedElsewhere({ source: 'invoice', payment: false })).toContain('請求書の画面')
  })
})

describe('まとめて直す仕訳で使っている科目', () => {
  it('件数の多い順に、補助科目ごとに数える。同じ仕訳の2行は1件にする', () => {
    const entries = [
      entry(1, ['debit', 1, '消耗品費', 1_000], ['credit', 9, '普通預金', 1_000, [5, '架空銀行']]),
      entry(
        2,
        ['debit', 1, '消耗品費', 700],
        ['debit', 1, '消耗品費', 300],
        ['credit', 9, '普通預金', 1_000, [5, '架空銀行']],
      ),
      entry(3, ['debit', 2, '会議費', 500], ['credit', 9, '普通預金', 500, [5, '架空銀行']]),
    ]
    expect(usedAccounts(entries)).toEqual([
      { key: '9/5', label: '普通預金 ／ 架空銀行', count: 3, amount: 2_500 },
      { key: '1', label: '消耗品費', count: 2, amount: 2_000 },
      { key: '2', label: '会議費', count: 1, amount: 500 },
    ])
  })
})
