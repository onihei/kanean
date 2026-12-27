import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import type { RuleInput } from '@kanean/shared'
import { DbRouter, type DataDb } from '../../db/router.js'
import { seedDataPlane } from '../../db/data/seed.js'
import { accounts, fiscalYears, subAccounts, taxCategories } from '../../db/data/schema.js'
import { bankImport } from '../../import/bankImport.js'
import type { BankTxn } from '../../import/bank.js'
import { registerService } from '../../masters/services.js'
import { confirmEntry, listDrafts, updateLineAccount } from '../confirm.js'
import {
  applyRule,
  createRule,
  deleteRule,
  listRules,
  orderRules,
  previewRule,
  setRuleActive,
  updateRule,
} from '../rules.js'

const BOOK = 'u_rules'
const REF = 'bank_ufj-1'
let tmp: string
let router: DbRouter
let db: DataDb

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-rules-'))
  process.env.DATA_DIR = tmp
  router = new DbRouter()
  db = router.bookDb(BOOK)
  seedDataPlane(db)
  db.insert(fiscalYears)
    .values({
      startDate: '2026-01-01',
      endDate: '2026-12-31',
      status: 'open',
      createdAt: '2026-01-01T00:00:00Z',
    })
    .run()
  registerService(db, { serviceKey: 'bank_ufj' })
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

const accountId = (name: string) =>
  db.select().from(accounts).where(eq(accounts.name, name)).all()[0].id
const taxId = (code: string) =>
  db.select().from(taxCategories).where(eq(taxCategories.code, code)).all()[0].id
const input = (account: string, over: Partial<RuleInput> = {}): RuleInput => ({
  matchOp: 'contains',
  matchValue: '',
  direction: 'any',
  amountMin: null,
  amountMax: null,
  accountRef: null,
  resultAccountId: accountId(account),
  resultSubAccountId: null,
  resultTaxCategoryId: null,
  memo: null,
  ...over,
})
const take = (...txns: Partial<BankTxn>[]) =>
  bankImport(router, BOOK, {
    accountRef: REF,
    transactions: txns.map((t) => ({
      txnDate: '2026-05-10',
      amount: 1000,
      direction: 'out',
      description: '',
      ...t,
    })),
  })
/** 確認待ちの「摘要 → 相手科目」。 */
const drafts = () =>
  Object.fromEntries(listDrafts(db, [1]).map((d) => [d.description, d.lines[1].accountName]))

describe('自動仕訳ルールの管理', () => {
  it('新しいルールは先頭に入り、並べ替え・直し・停止・削除ができる', () => {
    const a = createRule(db, input('通信費', { matchValue: 'A社' }))
    const b = createRule(db, input('会議費', { matchValue: 'B社', memo: ' 打ち合わせ ' }))
    expect(listRules(db).map((r) => r.id)).toEqual([b, a])
    expect(listRules(db)[0]).toMatchObject({
      matchValue: 'B社',
      memo: '打ち合わせ',
      isActive: true,
    })

    orderRules(db, [a, b])
    updateRule(db, a, input('水道光熱費', { matchValue: 'A社' }))
    expect(listRules(db).map((r) => [r.id, r.resultAccountId])).toEqual([
      [a, accountId('水道光熱費')],
      [b, accountId('会議費')],
    ])

    setRuleActive(db, b, false)
    expect(listRules(db).map((r) => r.isActive)).toEqual([true, false])
    deleteRule(db, b)
    expect(listRules(db).map((r) => r.id)).toEqual([a])
  })

  it('並べ替えは、いまのルールを過不足なく渡したときだけ', () => {
    const a = createRule(db, input('通信費', { matchValue: 'A社' }))
    const b = createRule(db, input('通信費', { matchValue: 'B社' }))
    for (const ids of [[a], [a, a], [a, b, 99]])
      expect(() => orderRules(db, ids)).toThrow('一覧が変わっています')
  })

  it('使えない条件や結果は受け付けない', () => {
    const other = db
      .select()
      .from(subAccounts)
      .where(eq(subAccounts.linkedAccountRef, REF))
      .all()[0].id
    const bad: [Partial<RuleInput>, RegExp][] = [
      [{}, /どれかで/],
      [{ matchValue: ' ・ ' }, /文字も入れて/],
      [{ matchOp: 'regex', matchValue: '(' }, /正規表現/],
      [{ amountMin: 5000, amountMax: 1000 }, /下限/],
      [{ amountMin: 100.5 }, /整数/],
      [{ matchValue: 'x', accountRef: 'nowhere' }, /取込口座/],
      [{ matchValue: 'x', resultAccountId: 99999 }, /勘定科目/],
      [{ matchValue: 'x', resultSubAccountId: other }, /補助科目/],
    ]
    for (const [over, message] of bad)
      expect(() => createRule(db, input('通信費', over))).toThrow(message)
  })
})

describe('取込明細への当てはめ', () => {
  it('上から順に見て、最初に合ったルールの科目になる。口座だけのルールは最後に見る', () => {
    createRule(db, input('通信費', { matchValue: 'ソラノワ' }))
    createRule(db, input('地代家賃', { matchValue: 'ソラノワ', amountMin: 80000 }))
    createRule(db, input('事業主貸', { accountRef: REF }))
    take(
      { description: 'ソラノワ 家賃', amount: 80000 },
      { description: 'ソラノワ 回線', amount: 5000 },
      { description: 'コンビニ' },
    )
    expect(drafts()).toEqual({
      'ソラノワ 家賃': '地代家賃',
      'ソラノワ 回線': '通信費',
      コンビニ: '事業主貸',
    })
    expect(listRules(db).map((r) => r.hits)).toEqual([1, 1, 1])
  })

  it('保存する前に、合う明細と、先に当たるルールの件数が分かる', () => {
    take(
      { description: 'ｿﾗﾉﾜ ｶｲｾﾝ', amount: 5000, txnDate: '2026-04-10' },
      { description: 'ｿﾗﾉﾜ ﾔﾁﾝ', amount: 80000 },
      { description: 'ベツノミセ' },
    )
    const rent = createRule(db, input('地代家賃', { matchValue: 'ソラノワ', amountMin: 80000 }))
    const preview = {
      id: null,
      resultAccountId: null,
      resultSubAccountId: null,
      resultTaxCategoryId: null,
    }

    const { matchValue, ...condition } = input('通信費', { matchValue: 'ソラノワ' })
    expect(previewRule(db, { ...condition, matchValue, ...preview })).toMatchObject({
      count: 2,
      takenByOthers: 0, // 新しいルールは先頭に入る
      waiting: 2,
      examples: [
        {
          txnDate: '2026-05-10',
          description: 'ｿﾗﾉﾜ ﾔﾁﾝ',
          amount: 80000,
          direction: 'out',
          counterAccount: '地代家賃',
        },
        { txnDate: '2026-04-10', description: 'ｿﾗﾉﾜ ｶｲｾﾝ' },
      ],
    })

    const wide = createRule(db, input('通信費', { matchValue }))
    orderRules(db, [rent, wide])
    expect(previewRule(db, { ...condition, matchValue, ...preview, id: wide })).toMatchObject({
      count: 2,
      takenByOthers: 1,
      waiting: 1,
    })
  })

  it('確認待ちの下書きに当てはめる。選び直した下書きと、確定した仕訳には触らない', () => {
    take(
      { description: 'ソラノワ 1月' },
      { description: 'ソラノワ 2月' },
      { description: 'ソラノワ 3月' },
    )
    const [first, second] = listDrafts(db, [1])
    confirmEntry(db, first.id)
    updateLineAccount(db, second.lines[1].id, { accountId: accountId('会議費') })

    const id = createRule(
      db,
      input('通信費', { matchValue: 'ソラノワ', resultTaxCategoryId: taxId('OUT') }),
    )
    expect(applyRule(db, id)).toBe(1)
    expect(applyRule(db, id)).toBe(0)
    const rows = listDrafts(db, [1])
    expect(rows.map((d) => [d.description, d.lines[1].accountName, d.edited])).toEqual([
      ['ソラノワ 2月', '会議費', true],
      ['ソラノワ 3月', '通信費', false],
    ])
    expect(rows[1].lines[1]).toMatchObject({ taxCategoryId: taxId('OUT'), taxAmount: null })
    expect(rows[1].origin).toMatchObject({
      reason: '自動仕訳ルール「ソラノワ」',
      confidence: 'high',
    })
  })
})
