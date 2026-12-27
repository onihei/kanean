import { eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'
import { oddBalances } from '../../closing/oddBalances.js'
import { accounts, fiscalYears, journalEntries } from '../../db/data/schema.js'
import { DbRouter, type DataDb } from '../../db/router.js'
import { bankImport } from '../../import/bankImport.js'
import { revertBulkEdit } from '../../journal/bulkEdit.js'
import { confirmEntry, listDrafts, updateLineAccount } from '../../journal/confirm.js'
import { getEntry } from '../../journal/entries.js'
import { createManualEntry } from '../../journal/manualEntry.js'
import { createCounterparty } from '../../masters/counterparties.js'
import { registerService } from '../../masters/services.js'
import { findCounterpartySubAccount } from '../../masters/subAccounts.js'
import { createDocument, getDocument } from '../documents.js'
import {
  cancelPayment,
  collectPayment,
  issueInvoice,
  linkPayment,
  paymentDefaults,
} from '../invoicing.js'
import { invoiceGaps } from '../receivables.js'
import { BOOK, invoice, line, openBook, useTempData } from './book.js'

useTempData()

let router: DbRouter
let db: DataDb
let fyId: number
let minato: number

beforeEach(() => {
  router = new DbRouter()
  const book = openBook(router)
  db = book.db
  fyId = book.fiscalYearId
  minato = createCounterparty(db, { name: '株式会社ミナト' })
})

const accountId = (name: string): number =>
  db.select().from(accounts).where(eq(accounts.name, name)).all()[0].id
const issued = (docNo: string, amount: number, counterpartyId = minato): number => {
  const id = createDocument(db, invoice({ docNo, counterpartyId, lines: [line(amount)] }))
  issueInvoice(db, id)
  return id
}
const receivableOf = (counterpartyId: number): number =>
  findCounterpartySubAccount(db, accountId('売掛金'), counterpartyId)!

interface Deposit {
  date?: string
  amount?: number
  debit?: string
  subAccountId?: number
  counterpartyId?: number
}
/** 売掛金を減らす仕訳を手で入れる。 */
const deposit = ({
  date = '2026-04-30',
  amount = 88_000,
  debit = '普通預金',
  subAccountId,
  counterpartyId,
}: Deposit = {}): number =>
  createManualEntry(db, {
    fiscalYearId: fyId,
    entryDate: date,
    description: 'ミナト 入金',
    lines: [
      { side: 'credit', accountId: accountId('売掛金'), subAccountId, counterpartyId, amount },
      { side: 'debit', accountId: accountId(debit), amount },
    ],
  })
const bookedOf = (id: number) => paymentDefaults(db, id).booked

describe('記帳済みの入金と請求書を結び付ける', () => {
  it('取引先の売掛金を減らした仕訳と結び付け、二重に記帳しない', () => {
    const id = issued('A-1', 80_000)
    const entryId = deposit({ subAccountId: receivableOf(minato) })
    expect(invoiceGaps(db, fyId)).toEqual([
      { counterpartyId: minato, name: '株式会社ミナト', short: 88_000, documentId: id },
    ])
    expect(bookedOf(id)).toEqual({ entryId, date: '2026-04-30', description: 'ミナト 入金' })

    const entries = db.select().from(journalEntries).all().length
    expect(linkPayment(db, id, entryId)).toEqual({
      amount: 88_000,
      withholding: 0,
      fee: 0,
      logId: null,
    })
    expect(db.select().from(journalEntries).all()).toHaveLength(entries)
    expect(getDocument(db, id)).toMatchObject({
      status: 'collected',
      paymentEntryId: entryId,
      paymentDate: '2026-04-30',
      received: { amount: 88_000, fee: 0, from: 'entry' },
    })
    expect(invoiceGaps(db, fyId)).toEqual([])
  })

  it('取引先を付けずに入れた入金は、結び付けるときに取引先を付ける。元に戻せば、元の仕訳に戻る', () => {
    const id = issued('A-1', 80_000)
    const entryId = deposit()
    const before = getEntry(db, entryId).lines
    expect(oddBalances(db, fyId)).toMatchObject([
      { balance: -88_000, title: expect.stringContaining('補助科目なしの売掛金') },
    ])

    const { logId } = linkPayment(db, id, entryId)
    expect(getEntry(db, entryId).lines[0]).toMatchObject({
      subAccountId: receivableOf(minato),
      counterpartyId: minato,
    })
    expect(oddBalances(db, fyId)).toEqual([])

    cancelPayment(db, id, true)
    expect(revertBulkEdit(db, [logId!]).skipped).toEqual([])
    expect(getDocument(db, id).status).toBe('issued')
    expect(getEntry(db, entryId).lines.map(({ id: _, ...l }) => l)).toEqual(
      before.map(({ id: _, ...l }) => l),
    )
  })

  it('手で入れた仕訳との結び付きを取り消しても、仕訳は残る', () => {
    const id = issued('A-1', 80_000)
    const entryId = deposit({ subAccountId: receivableOf(minato) })
    linkPayment(db, id, entryId)
    cancelPayment(db, id)
    expect(getDocument(db, id)).toMatchObject({ status: 'issued', paymentEntryId: null })
    expect(getEntry(db, entryId).status).toBe('confirmed')
  })

  it('取り込んだ入金との結び付きを取り消すと、確認待ちに戻る。元に戻すときは、確定のまま残す', () => {
    const id = issued('A-1', 80_000)
    registerService(db, { serviceKey: 'bank_ufj' })
    bankImport(router, BOOK, {
      accountRef: 'bank_ufj-1',
      transactions: [
        { txnDate: '2026-04-30', description: 'フリコミ ミナト', amount: 88_000, direction: 'in' },
      ],
    })
    const [draft] = listDrafts(db, [fyId])
    updateLineAccount(db, draft.lines[1].id, {
      accountId: accountId('売掛金'),
      subAccountId: receivableOf(minato),
    })
    confirmEntry(db, draft.id)

    linkPayment(db, id, draft.id)
    cancelPayment(db, id, true)
    expect(getEntry(db, draft.id).status).toBe('confirmed')
    linkPayment(db, id, draft.id)
    cancelPayment(db, id)
    expect(getEntry(db, draft.id).status).toBe('draft')
    expect(getDocument(db, id).status).toBe('issued')
  })

  it('返品・貸倒れや、ほかの取引先・ほかの額・発行前の入金は、候補にしない', () => {
    const id = issued('A-1', 80_000)
    const other = createCounterparty(db, { name: '株式会社ソラノワ' })
    issued('B-1', 80_000, other)
    const theirs = { subAccountId: receivableOf(minato) }
    deposit({ ...theirs, debit: '売上値引・返品' })
    deposit({ ...theirs, debit: '貸倒金(損失)' })
    deposit({ ...theirs, amount: 87_560 })
    deposit({ ...theirs, date: '2026-03-30' })
    deposit({ subAccountId: receivableOf(other) })
    deposit({ counterpartyId: other })
    db.update(journalEntries)
      .set({ status: 'draft' })
      .where(eq(journalEntries.id, deposit(theirs)))
      .run()
    expect(bookedOf(id)).toBeNull()

    const toOwner = deposit({ ...theirs, debit: '事業主貸', date: '2026-05-10' })
    expect(bookedOf(id)).toMatchObject({ entryId: toOwner })
  })

  it('1つの入金は、1枚の請求書にしか結び付けない。取引先の付いたものを先に出す', () => {
    const [first, second] = [issued('A-1', 80_000), issued('A-2', 80_000)]
    const loose = deposit({ date: '2026-04-10' })
    const own = deposit({ date: '2026-04-30', subAccountId: receivableOf(minato) })
    expect(bookedOf(first)).toMatchObject({ entryId: own })
    linkPayment(db, first, own)
    expect(bookedOf(second)).toMatchObject({ entryId: loose })
    expect(() => linkPayment(db, second, own)).toThrow('結び付けられません')
    expect(() => linkPayment(db, first, loose)).toThrow(/入金待ち/)
  })

  it('締めた年度の、取引先の無い仕訳は直せないので、候補にしない', () => {
    const id = issued('A-1', 80_000)
    deposit()
    db.update(fiscalYears).set({ status: 'closed' }).where(eq(fiscalYears.id, fyId)).run()
    expect(bookedOf(id)).toBeNull()
  })
})

describe('入金待ちの請求書と、売掛金の残高の食い違い', () => {
  it('請求書のとおりに残っていれば知らせない。請求書を作らずに計上した売上があって多いだけのときも知らせない', () => {
    issued('A-1', 80_000)
    expect(invoiceGaps(db, fyId)).toEqual([])
    const extra = [
      {
        side: 'debit' as const,
        accountId: accountId('売掛金'),
        subAccountId: receivableOf(minato),
        amount: 50_000,
      },
      { side: 'credit' as const, accountId: accountId('売上高'), amount: 50_000 },
    ]
    createManualEntry(db, { fiscalYearId: fyId, entryDate: '2026-05-31', lines: extra })
    expect(invoiceGaps(db, fyId)).toEqual([])
  })

  it('足りない額と同じ請求書があれば、それを開けるようにする。入金済みの請求書は数えない', () => {
    const [paid, small, large] = [
      issued('A-1', 10_000),
      issued('A-2', 80_000),
      issued('A-3', 200_000),
    ]
    collectPayment(db, { documentId: paid, paymentDate: '2026-04-20' })
    expect(invoiceGaps(db, fyId)).toEqual([])
    deposit({ subAccountId: receivableOf(minato) })
    expect(invoiceGaps(db, fyId)).toMatchObject([{ short: 88_000, documentId: small }])
    deposit({ subAccountId: receivableOf(minato), amount: 100_000, date: '2026-05-31' })
    expect(invoiceGaps(db, fyId)).toMatchObject([{ short: 188_000, documentId: null }])
    expect(large).toBeGreaterThan(small)
  })

  it('残高がマイナスのときは、残高の点検に任せる', () => {
    issued('A-1', 80_000)
    deposit({ subAccountId: receivableOf(minato), amount: 90_000 })
    expect(invoiceGaps(db, fyId)).toEqual([])
    expect(oddBalances(db, fyId)).toMatchObject([{ balance: -2_000 }])
  })
})
