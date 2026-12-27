import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { DbRouter, type DataDb } from '../../db/router.js'
import { seedDataPlane } from '../../db/data/seed.js'
import { accounts, documents, fiscalYears, subAccounts } from '../../db/data/schema.js'
import { bankImport } from '../../import/bankImport.js'
import type { BankTxn } from '../../import/bank.js'
import { confirmEntry, listDrafts, updateLineAccount } from '../../journal/confirm.js'
import { withSuggestions } from '../../journal/draftSuggestions.js'
import { deleteEntry, unconfirmEntry } from '../../journal/entries.js'
import { createManualEntry } from '../../journal/manualEntry.js'
import { createCounterparty } from '../../masters/counterparties.js'
import { registerService } from '../../masters/services.js'
import { trialBalance } from '../../reports/statements.js'
import { createDocument, getDocument } from '../documents.js'
import { issueInvoice } from '../invoicing.js'
import { matchDeposits, settleDeposit, type Deposit, type OpenInvoice } from '../receivables.js'

describe('入金と請求書の突き合わせ（純関数）', () => {
  const invoice = (
    id: number,
    receivable: number,
    kana: string,
    issueDate = '2026-05-31',
    over: Partial<OpenInvoice> = {},
  ): OpenInvoice => ({
    id,
    docNo: `INV-${id}`,
    counterpartyId: null,
    counterpartyName: null,
    counterpartyKana: kana,
    issueDate,
    dueDate: null,
    receivable,
    withheld: false,
    ...over,
  })
  const deposit = (
    id: number,
    amount: number,
    description: string,
    date = '2026-06-30',
  ): Deposit => ({ id, amount, description, date })
  const match = (d: Deposit[], i: OpenInvoice[]) => Object.fromEntries(matchDeposits(d, i))

  it('名義と金額が合えば確か', () => {
    expect(
      match(
        [deposit(1, 330000, 'フリコミ カ)ソラノワ')],
        [invoice(9, 330000, 'ミナト'), invoice(10, 330000, 'ソラノワ')],
      ),
    ).toEqual({ 1: { documentIds: [10], withholding: 0, fee: 0, confidence: 'high' } })
  })

  it('振込手数料が差し引かれた入金も、名義が合えば候補にする', () => {
    expect(
      match([deposit(1, 329560, 'フリコミ カ)ソラノワ')], [invoice(10, 330000, 'ソラノワ')]),
    ).toEqual({ 1: { documentIds: [10], withholding: 0, fee: 440, confidence: 'high' } })
    // 名義が読めなければ、金額がずれた請求書は出さない
    expect(match([deposit(1, 329560, 'フリコミ')], [invoice(10, 330000, 'ソラノワ')])).toEqual({})
  })

  it('請求書に書かなかった源泉徴収が引かれた入金も、名義が合えば候補にする', () => {
    // 165,000 の本体 150,000 に 10.21% ＝ 15,315
    expect(
      match([deposit(1, 149685, 'フリコミ カ)ソラノワ')], [invoice(10, 165000, 'ソラノワ')]),
    ).toEqual({ 1: { documentIds: [10], withholding: 15315, fee: 0, confidence: 'high' } })
    expect(
      match([deposit(1, 149245, 'フリコミ カ)ソラノワ')], [invoice(10, 165000, 'ソラノワ')]),
    ).toEqual({ 1: { documentIds: [10], withholding: 15315, fee: 440, confidence: 'high' } })
    // もう源泉徴収を引いて請求しているなら、二度は引かれない
    expect(
      match(
        [deposit(1, 149685, 'フリコミ カ)ソラノワ')],
        [invoice(10, 165000, 'ソラノワ', '2026-05-31', { withheld: true })],
      ),
    ).toEqual({})
  })

  it('摘要に名前が無くても、前に確定した入金から相手が分かっていれば名義が合ったものとみる', () => {
    const known = { ...deposit(1, 87670, 'フリコミ ウツワ'), payerId: 7 }
    expect(
      match([known], [invoice(10, 88000, 'カフエルポ', '2026-05-31', { counterpartyId: 7 })]),
    ).toEqual({ 1: { documentIds: [10], withholding: 0, fee: 330, confidence: 'high' } })
    expect(
      match([known], [invoice(10, 88000, 'カフエルポ', '2026-05-31', { counterpartyId: 8 })]),
    ).toEqual({})
  })

  it('同じ取引先の請求書をまとめた入金', () => {
    expect(
      match(
        [deposit(1, 550000, 'カ)ソラノワ')],
        [
          invoice(10, 330000, 'ソラノワ'),
          invoice(11, 220000, 'ソラノワ'),
          invoice(12, 220000, 'ミナト'),
        ],
      ),
    ).toEqual({ 1: { documentIds: [10, 11], withholding: 0, fee: 0, confidence: 'high' } })
  })

  it('毎月同じ額の請求は、古い入金を古い請求書に当てる', () => {
    const invoices = [
      invoice(11, 330000, 'ソラノワ', '2026-05-31'),
      invoice(10, 330000, 'ソラノワ', '2026-04-30'),
    ]
    expect(
      match(
        [
          deposit(2, 330000, 'カ)ソラノワ', '2026-06-30'),
          deposit(1, 330000, 'カ)ソラノワ', '2026-05-31'),
        ],
        invoices,
      ),
    ).toMatchObject({ 1: { documentIds: [10] }, 2: { documentIds: [11] } })
  })

  it('金額だけの一致は1枚に決まるときだけ、確かめる候補として出す', () => {
    expect(match([deposit(1, 88000, 'フリコミ')], [invoice(10, 88000, 'ソラノワ')])).toEqual({
      1: { documentIds: [10], withholding: 0, fee: 0, confidence: 'medium' },
    })
    expect(
      match(
        [deposit(1, 88000, 'フリコミ')],
        [invoice(10, 88000, 'ソラノワ'), invoice(11, 88000, 'ミナト')],
      ),
    ).toEqual({})
  })

  it('発行前の入金には当てない', () => {
    expect(
      match(
        [deposit(1, 88000, 'カ)ソラノワ', '2026-05-01')],
        [invoice(10, 88000, 'ソラノワ', '2026-05-31')],
      ),
    ).toEqual({})
  })
})

describe('取り込んだ入金を請求書の回収として確定する', () => {
  const BOOK = 'u_receivable'
  let tmp: string
  let router: DbRouter
  let db: DataDb
  let customer: number
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-receivable-'))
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
    customer = createCounterparty(db, { name: '株式会社ソラノワ', nameKana: 'ソラノワ' })
  })
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

  const issue = (amount: number, docNo: string) => {
    const id = createDocument(db, {
      docType: 'invoice',
      docNo,
      counterpartyId: customer,
      issueDate: '2026-05-31',
      lines: [{ amount, taxRate: 10 }],
    })
    issueInvoice(db, id)
    return id
  }
  const take = (txn: Partial<BankTxn>) => {
    bankImport(router, BOOK, {
      accountRef: 'bank_ufj-1',
      transactions: [
        {
          txnDate: '2026-06-30',
          amount: 1,
          direction: 'in',
          description: 'フリコミ カ)ソラノワ',
          ...txn,
        },
      ],
    })
    return withSuggestions(db, listDrafts(db, [1]))[0]
  }
  const balances = () =>
    Object.fromEntries(trialBalance(db, 1).rows.map((r) => [r.accountName, r.balance]))

  it('候補が下書きに付き、確定すると売掛金が消えて請求書が入金済みになる', () => {
    const id = issue(300000, 'A-1')
    const draft = take({ amount: 330000 })
    expect(draft.suggestion).toEqual({
      kind: 'invoice',
      documentIds: [id],
      withholding: 0,
      fee: 0,
      confidence: 'high',
      label: '株式会社ソラノワ　請求書 A-1',
      receivable: 330000,
    })

    settleDeposit(db, draft.id, [id])
    expect(getDocument(db, id)).toMatchObject({ status: 'collected', paymentEntryId: draft.id })
    expect(balances()).toEqual({ 普通預金: 330000, 売掛金: 0, 売上高: 330000 })
    expect(listDrafts(db, [1])).toEqual([])
  })

  it('差し引かれた振込手数料は支払手数料にする', () => {
    const id = issue(300000, 'A-1')
    const draft = take({ amount: 329560 })
    settleDeposit(db, draft.id, [id])
    expect(balances()).toEqual({ 普通預金: 329560, 売掛金: 0, 支払手数料: 440, 売上高: 330000 })
    expect(getDocument(db, id).received).toEqual({
      amount: 329560,
      withholding: 0,
      fee: 440,
      invoices: 1,
      from: 'imported',
    })
  })

  it('請求書に書かなかった源泉徴収は、源泉所得税にする', () => {
    const id = issue(300000, 'A-1')
    const draft = take({ amount: 299370 })
    expect(draft.suggestion).toMatchObject({
      documentIds: [id],
      withholding: 30630,
      fee: 0,
      confidence: 'high',
    })
    settleDeposit(db, draft.id, [id])
    expect(balances()).toEqual({ 普通預金: 299370, 売掛金: 0, 事業主貸: 30630, 売上高: 330000 })
    expect(getDocument(db, id).received).toEqual({
      amount: 299370,
      withholding: 30630,
      fee: 0,
      invoices: 1,
      from: 'imported',
    })
  })

  it('まとめて振り込まれた請求書を1件の仕訳で消し込む', () => {
    const ids = [issue(300000, 'A-1'), issue(100000, 'A-2')]
    const draft = take({ amount: 440000 })
    expect(draft.suggestion).toMatchObject({
      documentIds: ids,
      label: '株式会社ソラノワ　請求書2枚',
    })
    settleDeposit(db, draft.id, ids)
    expect(
      db.select().from(documents).where(eq(documents.paymentEntryId, draft.id)).all(),
    ).toHaveLength(2)
    expect(balances()).toMatchObject({ 普通預金: 440000, 売掛金: 0 })
    expect(getDocument(db, ids[0]).received).toEqual({
      amount: 440000,
      withholding: 0,
      fee: 0,
      invoices: 2,
      from: 'imported',
    })
  })

  it('金額が合わない請求書は選べない', () => {
    const id = issue(300000, 'A-1')
    const draft = take({ amount: 200000 })
    expect(() => settleDeposit(db, draft.id, [id])).toThrow('請求額 330,000円、入金 200,000円')
    expect(getDocument(db, id).status).toBe('issued')
  })

  it('入金の確定を取り消す・削除すると、請求書は入金待ちに戻る', () => {
    const id = issue(300000, 'A-1')
    const draft = take({ amount: 330000 })
    settleDeposit(db, draft.id, [id])
    unconfirmEntry(db, draft.id)
    expect(getDocument(db, id)).toMatchObject({ status: 'issued', paymentEntryId: null })
    settleDeposit(db, draft.id, [id])
    deleteEntry(db, draft.id)
    expect(getDocument(db, id)).toMatchObject({ status: 'issued', paymentEntryId: null })
  })

  it('手数料を分けた入金も、取り消すと取り込んだときの2行と候補に戻る', () => {
    const id = issue(300000, 'A-1')
    const draft = take({ amount: 329560 })
    settleDeposit(db, draft.id, [id])
    unconfirmEntry(db, draft.id)
    const back = withSuggestions(db, listDrafts(db, [1]))[0]
    const shape = (d: typeof draft) =>
      d.lines.map((l) => [
        l.lineNo,
        l.side,
        l.accountName,
        l.subAccountName,
        l.taxCategoryId,
        l.amount,
      ])
    expect(shape(back)).toEqual(shape(draft))
    expect(back.suggestion).toEqual(draft.suggestion)
  })
})

describe('請求書のほかの候補', () => {
  let tmp: string
  let router: DbRouter
  let db: DataDb
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-suggest-'))
    process.env.DATA_DIR = tmp
    router = new DbRouter()
    db = router.bookDb('u_transfer')
    seedDataPlane(db)
    db.insert(fiscalYears)
      .values({
        startDate: '2026-01-01',
        endDate: '2026-12-31',
        status: 'open',
        createdAt: '2026-01-01T00:00:00Z',
      })
      .run()
    registerService(db, { serviceKey: 'bank_ufj', name: '事業用' })
    registerService(db, { serviceKey: 'bank_shinsei', name: '貯蓄用' })
  })
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

  const take = (
    accountRef: string,
    direction: 'in' | 'out',
    txnDate = '2026-05-10',
    description = '振替',
  ) =>
    bankImport(router, 'u_transfer', {
      accountRef,
      transactions: [{ txnDate, amount: 100000, description, direction }],
    })
  const drafts = () => withSuggestions(db, listDrafts(db, [1]))
  const sub = (ref: string) =>
    db.select().from(subAccounts).where(eq(subAccounts.linkedAccountRef, ref)).all()[0]

  it('口座間の振替は、出金と入金のどちらの下書きにも相手の口座を添える', () => {
    take('bank_ufj-1', 'out')
    take('bank_shinsei-1', 'in')
    expect(drafts().map((d) => d.suggestion)).toEqual([
      { kind: 'transfer', outRawId: 1, inRawId: 2, label: '普通預金/貯蓄用', confidence: 'high' },
      { kind: 'transfer', outRawId: 1, inRawId: 2, label: '普通預金/事業用', confidence: 'high' },
    ])
  })

  it('出金側で振替として確定してあれば、後から取り込んだ入金側は「記帳済み」と知らせる', () => {
    take('bank_ufj-1', 'out')
    const [out] = drafts()
    updateLineAccount(db, out.lines[1].id, {
      accountId: sub('bank_shinsei-1').accountId,
      subAccountId: sub('bank_shinsei-1').id,
    })
    confirmEntry(db, out.id)
    take('bank_shinsei-1', 'in', '2026-05-12')
    expect(drafts()[0].suggestion).toEqual({
      kind: 'recorded',
      entryId: out.id,
      label: '5/10 振替',
      confidence: 'high',
    })
  })

  it('手入力で記帳した取引を後から取り込んだら知らせる。1件の仕訳は1件の明細にだけ当てる', () => {
    const cash = db.select().from(accounts).where(eq(accounts.name, '売上高')).all()[0].id
    const { accountId } = sub('bank_ufj-1')
    const entryId = createManualEntry(db, {
      entryDate: '2026-05-09',
      description: '5月分の入金',
      lines: [
        { side: 'debit', accountId, amount: 100000 },
        { side: 'credit', accountId: cash, amount: 100000 },
      ],
    })
    take('bank_ufj-1', 'in', '2026-05-10', 'フリコミ')
    take('bank_ufj-1', 'in', '2026-05-11', 'フリコミ 2')
    expect(drafts().map((d) => d.suggestion)).toEqual([
      { kind: 'recorded', entryId, label: '5/9 5月分の入金', confidence: 'medium' },
      null,
    ])
  })

  it('同じ口座から取り込んだ同じ額の取引は、別の取引として扱う', () => {
    take('bank_ufj-1', 'out', '2026-05-10', '家賃')
    confirmEntry(db, drafts()[0].id)
    take('bank_ufj-1', 'out', '2026-05-11', '駐車場')
    expect(drafts()[0].suggestion).toBeNull()
  })
})
