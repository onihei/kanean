import type { AuditLogView, EntrySnapshot } from '@kanean/shared'
import { describe, expect, it } from 'vitest'
import { amountOf, describeChange, type NamesOf } from '../history.js'

const names: NamesOf = {
  account: (id, sub) =>
    ({ 1: '消耗品費', 2: '会議費', 9: '普通預金' })[id] + (sub ? ` ／ ${sub}` : ''),
  counterparty: (id) => `取引先${id}`,
  taxCategory: (id) => `税区分${id}`,
}
const snapshot = (over: object = {}, line: object = {}): EntrySnapshot =>
  ({
    entry: { entryDate: '2026-05-01', description: '文房具', ...over },
    lines: [
      {
        side: 'debit',
        accountId: 1,
        subAccountId: null,
        amount: 1_100,
        counterpartyId: null,
        taxCategoryId: 3,
        ...line,
      },
      {
        side: 'credit',
        accountId: 9,
        subAccountId: null,
        amount: 1_100,
        counterpartyId: null,
        taxCategoryId: null,
      },
    ],
  }) as unknown as EntrySnapshot
const log = (after: EntrySnapshot): Pick<AuditLogView, 'action' | 'before' | 'after'> => ({
  action: 'update',
  before: snapshot(),
  after,
})

describe('変更の履歴', () => {
  it('変わったところだけを、前と後で書く', () => {
    expect(
      describeChange(log(snapshot({ entryDate: '2026-05-02', description: null })), names),
    ).toEqual(['日付: 2026/05/01 → 2026/05/02', '摘要: 文房具 → （なし）'])
    expect(describeChange(log(snapshot({}, { accountId: 2, taxCategoryId: 4 })), names)).toEqual([
      '科目・金額: 消耗品費 1,100 / 普通預金 1,100 → 会議費 1,100 / 普通預金 1,100',
      '税区分: 税区分3 → 税区分4',
    ])
    expect(describeChange(log(snapshot({}, { counterpartyId: 7 })), names)).toEqual([
      '取引先: （なし） → 取引先7',
    ])
  })

  it('削除と確定の取り消しは、変える前の内容だけを見せる', () => {
    expect(describeChange({ action: 'delete', before: snapshot(), after: null }, names)).toEqual([])
    expect(amountOf(snapshot())).toBe(1_100)
  })
})
