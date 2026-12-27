import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import type { DraftSuggestion, ManualEntryLineInput } from '@kanean/shared'
import { accounts, counterparties, fiscalYears } from '../../db/data/schema.js'
import { seedDataPlane } from '../../db/data/seed.js'
import { DbRouter, type DataDb } from '../../db/router.js'
import { syncCarryForward } from '../../closing/carryForward.js'
import { upsertOpeningBalance } from '../../closing/openingBalances.js'
import { openNextFiscalYear } from '../../closing/rollover.js'
import { bankImport } from '../../import/bankImport.js'
import { ignoreRawTransaction } from '../../import/rawStatus.js'
import { registerService } from '../../masters/services.js'
import { getOrCreateCounterpartySubAccount } from '../../masters/subAccounts.js'
import { recordWithheldSale } from '../../taxreturn/withheldSale.js'
import { confirmEntry, listDrafts } from '../confirm.js'
import { withSuggestions } from '../draftSuggestions.js'
import { getEntry, unconfirmEntry, updateEntry } from '../entries.js'
import { createManualEntry } from '../manualEntry.js'
import { confirmSplit } from '../split.js'

/** 科目を分けて入れる入出金。前回の分け方・源泉徴収の見分け・売掛金の残りの確かめ。 */
const BOOK = 'u_split'
let tmp: string
let router: DbRouter
let db: DataDb
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-split-'))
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
const payer = (name: string, nameKana: string | null = null) =>
  db
    .insert(counterparties)
    .values({ name, nameKana, isActive: true, createdAt: 'x', updatedAt: 'x' })
    .returning()
    .all()[0].id
const drafts = () => withSuggestions(db, listDrafts(db, [1]))
/** 1件の入出金を取り込み、できた下書きを候補つきで返す。 */
const take = (
  description: string,
  amount: number,
  txnDate: string,
  direction: 'in' | 'out' = 'in',
) => {
  bankImport(router, BOOK, {
    accountRef: 'bank_ufj-1',
    transactions: [{ txnDate, amount, direction, description }],
  })
  return drafts().find((d) => d.entryDate === txnDate && d.description === description)!
}
type Split = Extract<DraftSuggestion, { kind: 'split' }>
const splitOf = (s: DraftSuggestion | null) => {
  expect(s?.kind).toBe('split')
  const { reason, ready, lines } = s as Split
  return { reason, ready, lines: lines.map((l) => `${l.accountName} ${l.amount}`) }
}
const slip = (id: number) =>
  getEntry(db, id).lines.map(
    (l) => `${l.side === 'debit' ? '借' : '貸'} ${l.accountName} ${l.amount}`,
  )
/** 下書きの相手を分けて確定する（利用者が詳しい画面で分けた場合）。 */
const splitByHand = (id: number, lines: ManualEntryLineInput[]) => {
  const {
    entryDate,
    description,
    lines: [own],
  } = getEntry(db, id)
  updateEntry(db, id, { entryDate, description, lines: [own, ...lines] })
  confirmEntry(db, id)
}

describe('源泉徴収された入金', () => {
  it('はじめてでも、税抜か税込のきりのよい額から1円まで計算が合えば、売上と源泉に分ける', () => {
    expect(splitOf(take('フリコミ ブンゲイシヤ', 49_895, '2026-04-10').suggestion)).toEqual({
      reason: 'withheld',
      ready: false,
      lines: ['売上高 55000', '事業主貸 5105'],
    })
    expect(splitOf(take('フリコミ ミドリシンブン', 26_937, '2026-04-11').suggestion)).toEqual({
      reason: 'withheld',
      ready: false,
      lines: ['売上高 30000', '事業主貸 3063'],
    })
    expect(take('フリコミ アオゾラ', 55_000, '2026-04-12').suggestion).toBeNull()
  })

  it('名義の取引先が分かれば、そのまま確定できる。取り消すと、取り込んだときの2行に戻る', () => {
    const id = payer('株式会社文芸ひかり', 'ブンゲイヒカリ')
    const draft = take('フリコミ カ)ブンゲイヒカリ', 49_895, '2026-04-10')
    const suggestion = draft.suggestion as Split
    expect(suggestion).toMatchObject({
      ready: true,
      lines: [{ counterpartyId: id }, { counterpartyId: id }],
    })
    confirmSplit(db, draft.id, suggestion.lines)
    expect(slip(draft.id)).toEqual(['借 普通預金 49895', '貸 売上高 55000', '借 事業主貸 5105'])
    unconfirmEntry(db, draft.id, null, { asImported: true })
    expect(slip(draft.id)).toEqual(['借 普通預金 49895', '貸 未確定勘定 49895'])
    expect(drafts()[0].suggestion).toMatchObject({ kind: 'split', ready: true })
  })

  it('確定のときに書き直した摘要も、取り消すと明細のままに戻る', () => {
    const draft = take('フリコミ ブンゲイヒカリ', 49_895, '2026-04-10')
    recordWithheldSale(db, {
      entryDate: '2026-04-10',
      draftId: draft.id,
      counterpartyId: payer('文芸ひかり'),
      gross: 55_000,
      withholding: 5_105,
      description: '4月 原稿料',
    })
    expect(getEntry(db, draft.id).description).toBe('4月 原稿料')
    unconfirmEntry(db, draft.id, null, { asImported: true })
    expect(getEntry(db, draft.id).description).toBe('フリコミ ブンゲイヒカリ')
  })

  it('次からは、額が違っても同じ分け方にする。手数料は前回と同じ額とみる', () => {
    const counterpartyId = payer('文芸ひかり')
    const first = take('フリコミ ブンゲイヒカリ', 49_455, '2026-04-10')
    recordWithheldSale(db, {
      entryDate: '2026-04-10',
      draftId: first.id,
      counterpartyId,
      gross: 55_000,
      withholding: 5_105,
      fee: 440,
    })
    const next = take('フリコミ ブンゲイヒカリ', 99_350, '2026-05-10')
    expect(next.origin.reason).toBe('前回は科目を分けた明細')
    expect(next.lines[1].accountName).toBe('未確定勘定')
    expect(splitOf(next.suggestion)).toEqual({
      reason: 'withheld',
      ready: true,
      lines: ['売上高 110000', '事業主貸 10210', '支払手数料 440'],
    })
    // 計算の合わない額は、前回の分け方のまま確定させない。
    expect(splitOf(take('フリコミ ブンゲイヒカリ', 70_001, '2026-06-10').suggestion)).toMatchObject(
      { reason: 'withheld', ready: false },
    )
  })

  it('先に売上を立てた入金の次は、売掛金が残っていないことを知らせ、分け方を添える', () => {
    const counterpartyId = payer('文芸ひかり', 'ブンゲイヒカリ')
    const first = take('フリコミ ブンゲイヒカリ', 49_895, '2026-04-30')
    recordWithheldSale(db, {
      saleDate: '2026-03-31',
      entryDate: '2026-04-30',
      draftId: first.id,
      counterpartyId,
      gross: 55_000,
      withholding: 5_105,
    })
    const next = take('フリコミ ブンゲイヒカリ', 49_895, '2026-05-30')
    expect(next.origin).toMatchObject({
      confidence: 'medium',
      reason: expect.stringContaining('売上をまだ入れていないかもしれません'),
    })
    expect(splitOf(next.suggestion)).toMatchObject({ reason: 'withheld', ready: true })
  })
})

describe('売掛金が残っている取引先の入金', () => {
  /** 開始残高の売掛金（去年の売上）。 */
  const carried = (counterpartyId: number, amount: number) => {
    const ar = accountId('売掛金')
    upsertOpeningBalance(db, {
      fiscalYearId: 1,
      accountId: ar,
      subAccountId: getOrCreateCounterpartySubAccount(db, ar, counterpartyId),
      side: 'debit',
      amount,
    })
  }
  /** 終えた日に、総額で売掛金に立てた売上。 */
  const sold = (counterpartyId: number, entryDate: string, amount: number) => {
    const ar = accountId('売掛金')
    createManualEntry(db, {
      entryDate,
      lines: [
        {
          side: 'debit',
          accountId: ar,
          subAccountId: getOrCreateCounterpartySubAccount(db, ar, counterpartyId),
          amount,
          counterpartyId,
        },
        { side: 'credit', accountId: accountId('売上高'), amount, counterpartyId },
      ],
    })
  }
  const settle = (d: ReturnType<typeof take>) =>
    confirmSplit(db, d.id, (d.suggestion as Split).lines)

  it('去年の売掛金の入金は、源泉を引かれていても、今年の売上にしない', () => {
    const cp = payer('株式会社ソラノワ', 'ソラノワ')
    carried(cp, 165_000)
    const draft = take('フリコミ カ)ソラノワ', 149_685, '2026-01-25')
    expect(draft.suggestion).toMatchObject({
      confidence: 'high',
      lines: [{ counterpartyId: cp }, { counterpartyId: cp }],
    })
    expect(splitOf(draft.suggestion)).toEqual({
      reason: 'receivable',
      ready: true,
      lines: ['売掛金 165000', '事業主貸 15315'],
    })
    settle(draft)
    expect(slip(draft.id)).toEqual(['借 普通預金 149685', '貸 売掛金 165000', '借 事業主貸 15315'])

    // 翌月からは、売上を入れてあれば回収、入れていなければ売上。
    sold(cp, '2026-01-31', 165_000)
    const february = take('フリコミ カ)ソラノワ', 149_685, '2026-02-25')
    expect(splitOf(february.suggestion)).toEqual({
      reason: 'receivable',
      ready: true,
      lines: ['売掛金 165000', '事業主貸 15315'],
    })
    settle(february)
    expect(splitOf(take('フリコミ カ)ソラノワ', 149_685, '2026-03-25').suggestion)).toEqual({
      reason: 'withheld',
      ready: true,
      lines: ['売上高 165000', '事業主貸 15315'],
    })
  })

  it('確認待ちの入金が何か月分かあっても、古いものから売掛金に当てる', () => {
    const cp = payer('株式会社ソラノワ', 'ソラノワ')
    carried(cp, 165_000)
    take('フリコミ カ)ソラノワ', 149_685, '2026-02-25')
    take('フリコミ カ)ソラノワ', 149_685, '2026-01-25')
    expect(drafts().map((d) => [d.entryDate, (d.suggestion as Split).reason])).toEqual([
      ['2026-01-25', 'receivable'],
      ['2026-02-25', 'withheld'],
    ])
  })

  it('何件か残っていれば、額の合う売上だけを消す', () => {
    const cp = payer('株式会社ソラノワ', 'ソラノワ')
    sold(cp, '2026-01-31', 165_000)
    sold(cp, '2026-02-28', 88_000)
    sold(cp, '2026-03-31', 55_000)
    const linesFor = (amount: number, date = '2026-04-05') => {
      const { id, suggestion } = take('フリコミ カ)ソラノワ', amount, date)
      const lines = suggestion && splitOf(suggestion).lines
      ignoreRawTransaction(db, listDrafts(db, [1]).find((d) => d.id === id)!.rawId!)
      return lines
    }
    expect(linesFor(149_245)).toEqual(['売掛金 165000', '事業主貸 15315', '支払手数料 440'])
    expect(linesFor(87_670)).toEqual(['売掛金 88000', '支払手数料 330'])
    expect(linesFor(252_560)).toEqual(['売掛金 253000', '支払手数料 440'])
    // どれとも合わない額は、内金とみて、その額だけ消す（科目の推測が売掛金なら、分けるものは無い）
    expect(linesFor(100_000)).toBeNull()
    // まだ立てていない売上には当てない
    expect(linesFor(87_670, '2026-02-01')).toBeNull()
  })

  it('手数料を引かれた入金と、ちょうどの入金', () => {
    const cp = payer('合同会社ルポ', 'ルポ')
    carried(cp, 88_000)
    expect(splitOf(take('振込 フリコミ ド)ルポ', 87_670, '2026-01-20').suggestion)).toEqual({
      reason: 'receivable',
      ready: true,
      lines: ['売掛金 88000', '支払手数料 330'],
    })
  })

  it('入金のたびに売上にしている相手でも、去年の売掛金がちょうど残っていれば、その回収とみる', () => {
    const cp = payer('港商事')
    const sale = [
      {
        side: 'credit' as const,
        accountId: accountId('売上高'),
        amount: 88_000,
        counterpartyId: cp,
      },
    ]
    confirmSplit(db, take('フリコミ ミナトシヨウジ', 88_000, '2026-04-30').id, sale)
    expect(take('フリコミ ミナトシヨウジ', 88_000, '2026-05-30')).toMatchObject({
      suggestion: null,
      origin: { confidence: 'high' },
      lines: [{}, { accountName: '売上高' }],
    })
    carried(cp, 88_000)
    expect(splitOf(drafts()[0].suggestion)).toEqual({
      reason: 'receivable',
      ready: true,
      lines: ['売掛金 88000'],
    })
  })

  it('名義から相手が分からなくても、額の合う売掛金が1件だけなら候補に出す', () => {
    const minato = payer('港商事')
    carried(minato, 165_000)
    expect(take('フリコミ ミナトシヨウジ', 149_685, '2026-01-25').suggestion).toMatchObject({
      reason: 'receivable',
      ready: true,
      confidence: 'medium',
      lines: [{ counterpartyId: minato }, { counterpartyId: minato }],
    })
    carried(payer('青空出版'), 165_000)
    expect(splitOf(drafts()[0].suggestion)).toMatchObject({ reason: 'withheld', ready: false })
  })

  it('名義から相手が分からない入金は、差がよくある振込手数料の額のときだけ候補に出す', () => {
    const minato = payer('港商事')
    carried(minato, 220_000)
    expect(take('フリコミ カ)ミナトシヨウジ', 219_663, '2026-01-20').suggestion).toBeNull()
    const { suggestion } = take('フリコミ カ)ミナトシヨウジ', 219_670, '2026-01-21')
    expect(suggestion).toMatchObject({
      confidence: 'medium',
      lines: [{ counterpartyId: minato }, {}],
    })
    expect(splitOf(suggestion)).toEqual({
      reason: 'receivable',
      ready: true,
      lines: ['売掛金 220000', '支払手数料 330'],
    })
  })

  it('入金の確定を取り消した売上は、もう一度売上にせず、売掛金の入金とみる', () => {
    const cp = payer('文芸ひかり')
    const first = take('フリコミ ブンゲイヒカリ', 29_937, '2026-12-25')
    recordWithheldSale(db, {
      saleDate: '2026-11-30',
      entryDate: '2026-12-25',
      draftId: first.id,
      counterpartyId: cp,
      gross: 33_000,
      withholding: 3_063,
    })
    unconfirmEntry(db, first.id, null, { asImported: true })
    expect(drafts()[0].suggestion).toMatchObject({ lines: [{ counterpartyId: cp }] })
    expect(splitOf(drafts()[0].suggestion)).toEqual({
      reason: 'receivable',
      ready: true,
      lines: ['売掛金 29937'],
    })
  })

  it('前回は手数料を引かれた売掛金の入金でも、今回の売上がまだ入っていなければ知らせる', () => {
    const cp = payer('合同会社ルポ', 'ルポ')
    carried(cp, 88_000)
    settle(take('フリコミ ド)ルポ', 87_670, '2026-01-20'))
    expect(take('フリコミ ド)ルポ', 87_670, '2026-02-20').suggestion).toMatchObject({
      reason: 'again',
      ready: false,
      uncovered: true,
    })
  })
})

describe('年をまたぐ入金', () => {
  it('前の年の確認待ちの入金に当てた売掛金は、翌年の入金には当てない', () => {
    const cp = payer('合同会社ルポ', 'ルポ')
    const receivable = accountId('売掛金')
    createManualEntry(db, {
      entryDate: '2026-12-20',
      lines: [
        {
          side: 'debit',
          accountId: receivable,
          subAccountId: getOrCreateCounterpartySubAccount(db, receivable, cp),
          counterpartyId: cp,
          amount: 100_000,
        },
        { side: 'credit', accountId: accountId('売上高'), counterpartyId: cp, amount: 100_000 },
      ],
    })
    openNextFiscalYear(db)
    bankImport(router, BOOK, {
      accountRef: 'bank_ufj-1',
      transactions: ['2026-12-30', '2027-01-29'].map((txnDate) => ({
        txnDate,
        amount: 100_000,
        direction: 'in' as const,
        description: 'フリコミ ド)ルポ',
      })),
    })
    const reasons = () => {
      syncCarryForward(db)
      return withSuggestions(db, listDrafts(db, [1, 2])).map((d) => d.origin.reason)
    }
    const late = '売掛金の残りより多い入金（売上をまだ入れていないかもしれません）'
    expect(reasons()).toEqual(['合同会社ルポからの入金', late])
    confirmEntry(db, listDrafts(db, [1])[0].id)
    expect(reasons()).toEqual([late])
  })
})

describe('前回、科目を分けた入出金', () => {
  it('同じ額なら同じ分け方で確定できる', () => {
    const rent = take('ﾔﾁﾝ', 105_000, '2026-04-25', 'out')
    splitByHand(rent.id, [
      { side: 'debit', accountId: accountId('地代家賃'), amount: 100_000 },
      { side: 'debit', accountId: accountId('雑費'), amount: 5_000 },
    ])
    expect(splitOf(take('ﾔﾁﾝ', 105_000, '2026-05-25', 'out').suggestion)).toEqual({
      reason: 'again',
      ready: true,
      lines: ['地代家賃 100000', '雑費 5000'],
    })
    expect(splitOf(take('ﾔﾁﾝ', 108_000, '2026-06-25', 'out').suggestion)).toMatchObject({
      reason: 'again',
      ready: false,
    })
  })

  it('利息のある返済は、同じ額でも内訳を見直してもらう', () => {
    const loan = take('ﾍﾝｻｲ', 55_000, '2026-04-25', 'out')
    splitByHand(loan.id, [
      { side: 'debit', accountId: accountId('借入金'), amount: 50_000 },
      { side: 'debit', accountId: accountId('利子割引料'), amount: 5_000 },
    ])
    expect(splitOf(take('ﾍﾝｻｲ', 55_000, '2026-05-25', 'out').suggestion)).toEqual({
      reason: 'again',
      ready: false,
      lines: ['借入金 50000', '利子割引料 5000'],
    })
  })
})
