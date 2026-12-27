import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { and, eq } from 'drizzle-orm'
import type { ManualEntryLineInput } from '@kanean/shared'
import { syncCarryForward } from '../../closing/carryForward.js'
import { upsertOpeningBalance } from '../../closing/openingBalances.js'
import { accounts, fiscalYears, subAccounts } from '../../db/data/schema.js'
import { seedDataPlane } from '../../db/data/seed.js'
import { DbRouter, type DataDb } from '../../db/router.js'
import { collectPayment, issueInvoice } from '../../documents/invoicing.js'
import { createDocument } from '../../documents/documents.js'
import { bulkEdit, revertBulkEdit } from '../../journal/bulkEdit.js'
import { getEntry } from '../../journal/entries.js'
import { createManualEntry } from '../../journal/manualEntry.js'
import { createCounterparty } from '../../masters/counterparties.js'
import { getOrCreateCounterpartySubAccount } from '../../masters/subAccounts.js'
import { buildIncomeTaxReturn } from '../incomeTax.js'
import { recordWithheldSale } from '../withheldSale.js'
import { markExpectedWithholding, unmarkedWithholding, withheldTax } from '../withheldTax.js'

/** 源泉徴収を、売上の年の申告に入れる。2026年と2027年が開いている帳簿で見る。 */
let tmp: string
let db: DataDb
let customer: number
const [FY2026, FY2027] = [1, 2]

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-withheld-'))
  process.env.DATA_DIR = tmp
  db = new DbRouter().bookDb('u_withheld')
  seedDataPlane(db)
  for (const year of [2026, 2027])
    db.insert(fiscalYears)
      .values({
        startDate: `${year}-01-01`,
        endDate: `${year}-12-31`,
        status: 'open',
        createdAt: 'x',
      })
      .run()
  customer = createCounterparty(db, {
    name: '株式会社ソラノワ',
    prefecture: '東京都',
    address1: '千代田区1-1',
  })
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

const id = (name: string) => db.select().from(accounts).where(eq(accounts.name, name)).all()[0].id
const receivable = (cp: number) => ({
  accountId: id('売掛金'),
  subAccountId: getOrCreateCounterpartySubAccount(db, id('売掛金'), cp),
  counterpartyId: cp,
})
const withheld = () => {
  const accountId = id('事業主貸')
  return {
    accountId,
    subAccountId: db
      .select()
      .from(subAccounts)
      .where(and(eq(subAccounts.accountId, accountId), eq(subAccounts.name, '源泉所得税')))
      .all()[0].id,
  }
}
const book = (entryDate: string, lines: ManualEntryLineInput[]) =>
  createManualEntry(db, { entryDate, lines })
const sell = (entryDate: string, amount: number, cp = customer) =>
  book(entryDate, [
    { side: 'debit', ...receivable(cp), amount },
    { side: 'credit', accountId: id('売上高'), amount, counterpartyId: cp },
  ])
/** 源泉徴収を引かれて、売掛金が入金される。 */
const collect = (entryDate: string, amount: number, cut: number, cp = customer) =>
  book(entryDate, [
    { side: 'debit', accountId: id('普通預金'), amount: amount - cut },
    { side: 'debit', ...withheld(), amount: cut },
    { side: 'credit', ...receivable(cp), amount },
  ])

describe('所得の内訳と、差し引く源泉徴収', () => {
  it('支払者ごとに集め、第一表の源泉徴収税額と一致する', () => {
    const other = createCounterparty(db, { name: '文芸ひかり' })
    recordWithheldSale(db, {
      entryDate: '2026-03-01',
      counterpartyId: customer,
      gross: 110_000,
      withholding: 10_210,
    })
    recordWithheldSale(db, {
      entryDate: '2026-09-01',
      counterpartyId: customer,
      gross: 220_000,
      withholding: 20_420,
    })
    recordWithheldSale(db, {
      entryDate: '2026-06-01',
      counterpartyId: other,
      gross: 55_000,
      withholding: 5_105,
    })
    const { incomeDetail, withholding } = buildIncomeTaxReturn(db, FY2026)
    expect(incomeDetail).toEqual([
      {
        counterpartyId: customer,
        payerName: '株式会社ソラノワ',
        payerAddress: '東京都千代田区1-1',
        revenue: 330_000,
        withholding: 30_630,
      },
      {
        counterpartyId: other,
        payerName: '文芸ひかり',
        payerAddress: null,
        revenue: 55_000,
        withholding: 5_105,
      },
    ])
    expect(withholding).toBe(35_735)
  })

  it('源泉の行に支払者を付けていなければ、売上の行の取引先を支払者とみる', () => {
    book('2026-05-01', [
      { side: 'debit', accountId: id('普通預金'), amount: 49_895 },
      { side: 'debit', ...withheld(), amount: 5_105 },
      { side: 'credit', accountId: id('売上高'), amount: 55_000, counterpartyId: customer },
    ])
    expect(withheldTax(db, FY2026).rows).toMatchObject([
      { payerName: '株式会社ソラノワ', revenue: 55_000, withholding: 5_105 },
    ])
  })

  it('去年の売上の入金で引かれた分は入れず、今年の売上が翌年に入金されたときの分を入れる', () => {
    upsertOpeningBalance(db, {
      fiscalYearId: FY2026,
      ...receivable(customer),
      side: 'debit',
      amount: 165_000,
    })
    collect('2026-01-25', 165_000, 15_315)
    sell('2026-11-30', 110_000)
    collect('2026-12-25', 110_000, 10_210)
    sell('2026-12-31', 165_000)
    expect(withheldTax(db, FY2026)).toMatchObject({
      total: 10_210,
      rows: [{ payerName: '株式会社ソラノワ', revenue: 110_000, withholding: 10_210 }],
      prior: 15_315,
      later: 0,
      expected: [
        {
          date: '2026-12-31',
          payerName: '株式会社ソラノワ',
          receivable: 165_000,
          withholding: 15_315,
          invoiced: false,
        },
      ],
    })

    collect('2027-01-25', 165_000, 15_315)
    expect(buildIncomeTaxReturn(db, FY2026)).toMatchObject({
      withholding: 25_525,
      priorWithholding: 15_315,
      laterWithholding: 15_315,
      expectedWithholding: [],
      incomeDetail: [{ revenue: 275_000 }],
    })
    syncCarryForward(db)
    expect(withheldTax(db, FY2027)).toMatchObject({ total: 0, rows: [], prior: 15_315 })
  })

  it('請求書に書かずに引かれた源泉徴収は、その請求書の売上の年に入れる', () => {
    const documentId = createDocument(db, {
      docType: 'invoice',
      docNo: 'A-1',
      counterpartyId: customer,
      issueDate: '2026-12-31',
      lines: [{ amount: 150_000, taxRate: 10 }],
    })
    issueInvoice(db, documentId)
    upsertOpeningBalance(db, {
      fiscalYearId: FY2026,
      ...receivable(customer),
      side: 'debit',
      amount: 55_000,
    })
    collectPayment(db, { documentId, paymentDate: '2027-01-31', amount: 149_685 })
    expect(withheldTax(db, FY2026)).toMatchObject({
      later: 15_315,
      rows: [{ revenue: 165_000, withholding: 15_315 }],
    })
  })
})

it('入金より先に申告するときは、売上の仕訳に源泉徴収を入れられる。元に戻せる', () => {
  sell('2026-11-30', 165_000)
  collect('2026-12-25', 165_000, 15_315)
  const december = sell('2026-12-31', 165_000)
  const logIds = markExpectedWithholding(db, FY2026)
  const slip = () => getEntry(db, december).lines.map((l) => `${l.accountName} ${l.amount}`)
  expect(slip()).toEqual(['売掛金 149685', '売上高 165000', '事業主貸 15315'])
  expect(withheldTax(db, FY2026)).toMatchObject({
    total: 30_630,
    unpaid: 15_315,
    expected: [],
    rows: [{ revenue: 330_000 }],
  })
  revertBulkEdit(db, logIds)
  expect(slip()).toEqual(['売掛金 165000', '売上高 165000'])
})

describe('源泉所得税になっていない源泉徴収', () => {
  it('売上や入金と同じ仕訳の、額の合う事業主貸や経費を、科目ごとに知らせる。直せば無くなる', () => {
    const cut = (accountName: string, amount: number, gross: number) =>
      book('2026-04-30', [
        { side: 'debit', accountId: id('普通預金'), amount: gross - amount },
        { side: 'debit', accountId: id(accountName), amount },
        { side: 'credit', accountId: id('売上高'), amount: gross },
      ])
    const [a, b, c] = [
      cut('事業主貸', 3_063, 33_000),
      cut('事業主貸', 3_063, 30_000),
      cut('租税公課', 5_105, 55_000),
    ]
    cut('支払手数料', 440, 55_000)
    cut('事業主貸', 3_000, 33_000)
    const found = unmarkedWithholding(db, FY2026)
    expect(found).toEqual([
      { accountId: id('事業主貸'), subAccountId: null, entryIds: [a, b], amount: 6_126 },
      { accountId: id('租税公課'), subAccountId: null, entryIds: [c], amount: 5_105 },
    ])
    for (const { entryIds, accountId, subAccountId } of found)
      bulkEdit(db, {
        ids: entryIds,
        account: { from: { accountId, subAccountId }, to: withheld() },
      })
    expect(unmarkedWithholding(db, FY2026)).toEqual([])
    expect(withheldTax(db, FY2026).total).toBe(11_231)
  })
})
