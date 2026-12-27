import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { DbRouter, type DataDb } from '../../db/router.js'
import { seedDataPlane } from '../../db/data/seed.js'
import {
  accounts,
  fiscalYears,
  importBatches,
  openingBalances,
  rawTransactions,
  subAccounts,
} from '../../db/data/schema.js'
import { syncCarryForward } from '../../closing/carryForward.js'
import { setClosingCheck } from '../../closing/checks.js'
import { bookEntry } from '../../closing/entries.js'
import { createDocument } from '../../documents/documents.js'
import { collectPayment, issueInvoice } from '../../documents/invoicing.js'
import { createFilingRecord } from '../../filing/records.js'
import { bankImport } from '../../import/bankImport.js'
import { confirmEntry, listDrafts } from '../../journal/confirm.js'
import { createManualEntry } from '../../journal/manualEntry.js'
import { updateBusinessSettings } from '../../masters/businessSettings.js'
import { createCounterparty } from '../../masters/counterparties.js'
import { registerService } from '../../masters/services.js'
import { buildHome } from '../home.js'
import { updateTaxProfile } from '../../taxreturn/profile.js'

const BOOK = 'u_home'
let tmp: string
let router: DbRouter
let db: DataDb
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-home-'))
  process.env.DATA_DIR = tmp
  router = new DbRouter()
  db = router.bookDb(BOOK)
  seedDataPlane(db)
  addYear(2026)
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

const addYear = (year: number, status = 'open') =>
  db
    .insert(fiscalYears)
    .values({
      startDate: `${year}-01-01`,
      endDate: `${year}-12-31`,
      status,
      createdAt: '2026-01-01T00:00:00Z',
    })
    .run()
const account = (name: string) =>
  db.select().from(accounts).where(eq(accounts.name, name)).all()[0].id
const on = (date: string, yearId = 1) => buildHome(db, yearId, new Date(`${date}T09:00:00`))
const spend = (accountId: number, subAccountId: number | null, amount: number) =>
  createManualEntry(db, {
    entryDate: '2026-05-10',
    lines: [
      { side: 'debit', accountId: account('消耗品費'), amount },
      { side: 'credit', accountId, subAccountId, amount },
    ],
  })
const sale = (amount: number) =>
  createManualEntry(db, {
    entryDate: '2026-06-10',
    lines: [
      { side: 'debit', accountId: account('現金'), amount },
      { side: 'credit', accountId: account('売上高'), amount },
    ],
  })

describe('ホームの「やること」', () => {
  it('作ったばかりの帳簿は、設定がどれも終わっていない', () => {
    const home = on('2026-05-20')
    expect(home.setup).toEqual({ business: false, opening: false, service: false, entries: false })
    expect(home.todo).toEqual({
      drafts: 0,
      unbookedRows: [],
      unbalanced: [],
      oddBalances: [],
      suspense: [],
      staleImports: [],
      filings: [],
      handovers: [],
      nextYear: null,
    })
    expect(home).toMatchObject({ today: '2026-05-20', accounts: [], receivables: [] })

    updateBusinessSettings(db, { businessName: '青葉' })
    registerService(db, { serviceKey: 'bank_ufj' })
    db.insert(openingBalances)
      .values({ fiscalYearId: 1, accountId: account('現金'), side: 'debit', amount: 1000 })
      .run()
    expect(on('2026-05-20').setup).toEqual({
      business: true,
      opening: true,
      service: true,
      entries: false,
    })
  })

  it('仕訳を数件試しただけでは、付け始めたとはみない（前の会計ソフトの仕訳帳を取り込む案内を消さない）', () => {
    const cash = account('現金')
    for (let n = 0; n < 9; n++) spend(cash, null, 100)
    expect(on('2026-05-20').setup.entries).toBe(false)
    spend(cash, null, 100)
    expect(on('2026-05-20').setup.entries).toBe(true)
  })

  it('最初の年度に始めたと印を付ければ、開始残高は済んだことになる', () => {
    setClosingCheck(db, 1, 'noOpening', true)
    expect(on('2026-05-20').setup.opening).toBe(true)
    setClosingCheck(db, 1, 'noOpening', false)
    expect(on('2026-05-20').setup.opening).toBe(false)
  })

  it('確認待ちの仕訳・残高の合わない口座・仕訳になっていない明細を数える', () => {
    const service = registerService(db, { serviceKey: 'bank_ufj', name: '事業用' })
    db.insert(openingBalances)
      .values({
        fiscalYearId: 1,
        accountId: service.accountId,
        subAccountId: service.subAccountId,
        side: 'debit',
        amount: 100000,
      })
      .run()
    bankImport(router, BOOK, {
      accountRef: service.accountRef,
      transactions: [
        {
          txnDate: '2026-05-10',
          amount: 3000,
          direction: 'out',
          balance: 97000,
          description: 'デンキ',
        },
      ],
    })
    // 確認待ちの分まで足せば合う
    expect(on('2026-05-20').todo).toMatchObject({ drafts: 1, unbalanced: [], unbookedRows: [] })

    confirmEntry(db, listDrafts(db, [1])[0].id)
    spend(service.accountId, service.subAccountId, 500)
    expect(on('2026-05-20').todo).toMatchObject({
      drafts: 0,
      unbalanced: [{ year: 2026, label: '事業用', difference: 500, gaps: 0 }],
    })

    const raw = db.select().from(rawTransactions).all()[0]
    const pending = (txnDate: string) =>
      db
        .insert(rawTransactions)
        .values({
          ...raw,
          id: undefined,
          txnDate,
          dedupHash: txnDate,
          status: 'pending',
          journalEntryId: null,
          balance: null,
        })
        .run()
    pending('2026-06-01')
    pending('2024-06-01') // 開いている年度の外は数えない
    expect(on('2026-05-20').todo.unbookedRows).toEqual([{ year: 2026, count: 1 }])
  })

  it('翌年度へ持ち越した残高のことは、始まった年度にだけ出す', () => {
    addYear(2027)
    const [bank, suspense] = [account('普通預金'), account('未確定勘定')]
    createManualEntry(db, {
      entryDate: '2026-05-10',
      lines: [
        { side: 'debit', accountId: suspense, amount: 3000 },
        { side: 'credit', accountId: bank, amount: 3000 },
      ],
    })
    syncCarryForward(db)
    const { oddBalances, suspense: undecided } = on('2027-01-20', 2).todo
    expect(oddBalances.map((o) => [o.year, o.title])).toEqual([
      [2026, '普通預金がマイナスになっています（△3,000円）'],
    ])
    expect(undecided).toEqual([{ year: 2026, accountId: suspense, amount: 3000 }])
  })

  it('前に取り込んだ銀行・カードの間が空いたら知らせる（一度も取り込んでいない口座と通販は出さない）', () => {
    const bank = registerService(db, { serviceKey: 'bank_ufj' })
    const amazon = registerService(db, { serviceKey: 'amazon' })
    registerService(db, { serviceKey: 'card_mufg_visa' })
    for (const s of [bank, amazon]) {
      for (const importedAt of ['2026-02-01T00:00:00Z', '2026-03-01T00:00:00Z'])
        db.insert(importBatches)
          .values({ sourceType: s.serviceKey, accountRef: s.accountRef, importedAt })
          .run()
    }
    expect(on('2026-04-10').todo.staleImports).toEqual([])
    expect(on('2026-04-11').todo.staleImports).toEqual([
      { subAccountId: bank.subAccountId, name: bank.name, lastImportedOn: '2026-03-01' },
    ])
  })

  it('12月から、締めるか提出を記録するまで、申告の期限を出す', () => {
    expect(on('2026-12-01').todo.filings).toEqual([]) // まだ1件も記帳していない
    spend(account('現金'), null, 300)
    expect(on('2026-11-30').todo.filings).toEqual([])
    const due = {
      year: 2026,
      closed: false,
      incomeTax: { due: '2027-03-15', filed: false, difference: null },
      consumption: { due: '2027-03-31', filed: false, difference: null },
    }
    expect(on('2026-12-01').todo.filings).toEqual([due])

    createFilingRecord(db, 1, {
      taxKind: 'income_tax',
      method: 'corner_etax',
      submittedOn: '2027-02-20',
    })
    expect(on('2027-02-21').todo.filings).toEqual([
      { ...due, incomeTax: { ...due.incomeTax, filed: true } },
    ])
    // 免税事業者は、所得税を出せば終わり
    updateTaxProfile(db, 1, { taxMethod: 'exempt' })
    expect(on('2027-02-21').todo.filings).toEqual([])
  })

  it('提出した後に帳簿を直して税額が変わったら、どちらの額も添えて出す', () => {
    updateTaxProfile(db, 1, { taxMethod: 'exempt' })
    sale(5_000_000)
    const { amount } = createFilingRecord(db, 1, {
      taxKind: 'income_tax',
      method: 'corner_etax',
      submittedOn: '2027-02-20',
    })
    expect(amount).toBeGreaterThan(0)
    expect(on('2027-02-21').todo.filings).toEqual([])

    sale(1_000_000)
    const [filing] = on('2027-02-21').todo.filings
    expect(filing.incomeTax).toMatchObject({ filed: true, difference: { filed: amount } })
    expect(filing.incomeTax.difference!.now).toBeGreaterThan(amount!)

    // 出し直せば、その額と比べる
    createFilingRecord(db, 1, {
      taxKind: 'income_tax',
      method: 'corner_etax',
      submittedOn: '2027-03-01',
    })
    expect(on('2027-03-02').todo.filings).toEqual([])
  })

  it('前の会計ソフトで申告した年度は、期限を過ぎていても申告は出さず、締めるまで引き継ぎの途中として出す', () => {
    spend(account('現金'), null, 300)
    setClosingCheck(db, 1, 'elsewhere', true)
    expect(on('2027-04-01').todo).toMatchObject({ filings: [], handovers: [2026] })
    db.update(fiscalYears).set({ status: 'closed' }).run()
    expect(on('2027-04-01').todo.handovers).toEqual([])
  })

  it('申告より先に年度を締めても、出したことを記録するか、期限を過ぎてしばらくするまでは、額と一緒に出す', () => {
    sale(5_000_000)
    expect(on('2027-02-01').todo.filings).toMatchObject([{ year: 2026, closed: false }])
    db.update(fiscalYears).set({ status: 'closed' }).run()
    const [filing] = on('2027-02-01').todo.filings
    expect(filing).toMatchObject({ year: 2026, closed: true, incomeTax: { filed: false } })
    expect(filing.incomeTax.amount).toBeGreaterThan(0)
    expect(on('2027-04-30').todo.filings).toHaveLength(1)
    expect(on('2027-05-01').todo.filings).toEqual([])
    createFilingRecord(db, 1, {
      taxKind: 'income_tax',
      method: 'corner_etax',
      submittedOn: '2027-02-20',
    })
    createFilingRecord(db, 1, {
      taxKind: 'consumption',
      method: 'corner_etax',
      submittedOn: '2027-02-20',
    })
    expect(on('2027-02-21').todo.filings).toEqual([])
  })

  it('年が明けて、その年の年度がまだ無ければ、次の年度を出す', () => {
    expect(on('2026-12-31').todo.nextYear).toBeNull()
    expect(on('2027-01-01').todo.nextYear).toBe(2027)
    addYear(2027)
    expect(on('2027-01-01').todo.nextYear).toBeNull()
  })
})

describe('ホームの売上・経費・所得', () => {
  const entry = (entryDate: string, debit: string, credit: string, amount: number) =>
    createManualEntry(db, {
      entryDate,
      lines: [
        { side: 'debit', accountId: account(debit), amount },
        { side: 'credit', accountId: account(credit), amount },
      ],
    })
  const closing = (yearId: number, date: string, amount: number) =>
    db.transaction((tx) =>
      bookEntry(
        tx,
        { fiscalYearId: yearId, date, source: 'depreciation' },
        {
          ref: '1',
          description: '減価償却',
          lines: [
            { side: 'debit', accountId: account('減価償却費'), amount },
            { side: 'credit', accountId: account('減価償却累計額'), amount },
          ],
        },
      ),
    )

  it('1年目は、損益計算書と同じ額だけを出す', () => {
    entry('2026-03-01', '現金', '売上高', 100_000)
    entry('2026-12-20', '消耗品費', '現金', 30_000)
    closing(1, '2026-12-31', 20_000)
    expect(on('2026-12-27').result).toMatchObject({
      comparedWith: null,
      sales: { current: 100_000 },
      expenses: { current: 50_000 },
      income: { current: 50_000 },
    })
  })

  it('年の途中は前の年の同じ日までと比べ、決算の仕訳は、今年も入っているときだけ前の年の分も足す', () => {
    addYear(2027)
    entry('2026-03-01', '現金', '売上高', 100_000)
    entry('2026-11-01', '現金', '売上高', 70_000) // まだ先の月
    closing(1, '2026-12-31', 20_000)
    entry('2027-03-01', '現金', '売上高', 150_000)
    expect(on('2027-06-30', 2).result).toMatchObject({
      comparedWith: 'same_day',
      sales: { current: 150_000, prior: 100_000 },
      expenses: { current: 0, prior: 0 },
    })

    closing(2, '2027-12-31', 25_000)
    expect(on('2027-06-30', 2).result).toMatchObject({
      sales: { prior: 100_000 },
      expenses: { current: 25_000, prior: 20_000 },
      income: { current: 125_000, prior: 80_000 },
    })
    // 終わった年は、1年どうし
    expect(on('2028-01-10', 2).result).toMatchObject({
      comparedWith: 'year',
      sales: { prior: 170_000 },
      income: { prior: 150_000 },
    })
  })
})

describe('ホームの口座と入金の予定', () => {
  it('現金・預金の残高とカードの未払いを、口座ごとに出す', () => {
    const card = registerService(db, { serviceKey: 'card_mufg_visa', name: 'カード' })
    const bank = registerService(db, { serviceKey: 'bank_ufj', name: '事業用' })
    registerService(db, { serviceKey: 'amazon' })
    db.insert(openingBalances)
      .values({
        fiscalYearId: 1,
        accountId: bank.accountId,
        subAccountId: bank.subAccountId,
        side: 'debit',
        amount: 50000,
      })
      .run()
    spend(card.accountId, card.subAccountId, 1200)
    spend(account('現金'), null, 300)
    spend(account('普通預金'), null, 700)
    spend(bank.accountId, bank.subAccountId, 10000)
    // 通販の未払いなど、カードでない未払金は出さない
    spend(
      card.accountId,
      db.select().from(subAccounts).where(eq(subAccounts.importSourceType, 'amazon')).all()[0].id,
      999,
    )
    expect(on('2026-05-20').accounts.map((a) => [a.name, a.kind, a.balance])).toEqual([
      ['現金', 'cash', -300],
      ['事業用', 'cash', 40000],
      ['普通預金', 'cash', -700],
      ['カード', 'card', 1200],
    ])
  })

  it('入金を待っている請求書を、期日の早い順に出す', () => {
    const counterpartyId = createCounterparty(db, { name: '株式会社ソラノワ' })
    const issue = (docNo: string, amount: number, dueDate: string | null, withholding = false) => {
      const id = createDocument(db, {
        docType: 'invoice',
        docNo,
        counterpartyId,
        issueDate: '2026-05-31',
        dueDate,
        lines: [{ amount, taxRate: 10, withholding }],
      })
      issueInvoice(db, id)
      return id
    }
    issue('A', 10000, null)
    issue('B', 100000, '2026-07-31', true)
    issue('C', 30000, '2026-06-30')
    collectPayment(db, { documentId: issue('D', 40000, '2026-06-30'), paymentDate: '2026-06-30' })
    expect(
      on('2026-07-01').receivables.map((r) => [r.docNo, r.counterpartyName, r.dueDate, r.amount]),
    ).toEqual([
      ['C', '株式会社ソラノワ', '2026-06-30', 33000],
      ['B', '株式会社ソラノワ', '2026-07-31', 110000 - 10210],
      ['A', '株式会社ソラノワ', null, 11000],
    ])
  })
})
