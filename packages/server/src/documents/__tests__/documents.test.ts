import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import {
  accounts,
  journalEntries,
  journalLines,
  subAccounts,
  taxCategories,
} from '../../db/data/schema.js'
import type { DataDb } from '../../db/router.js'
import { deleteEntry, getEntry } from '../../journal/entries.js'
import { createCounterparty } from '../../masters/counterparties.js'
import { registerService } from '../../masters/services.js'
import { trialBalance } from '../../reports/reports.js'
import {
  createDocument,
  getDocument,
  listDocuments,
  restoreDocument,
  updateDocument,
  voidDocument,
} from '../documents.js'
import { cancelPayment, collectPayment, issueInvoice, paymentDefaults } from '../invoicing.js'
import { invoice, line, linesOf, openBook, useTempData } from './book.js'

useTempData()

const accountId = (db: DataDb, name: string): number =>
  db.select().from(accounts).where(eq(accounts.name, name)).get()!.id
const receivableSubs = (db: DataDb) =>
  db
    .select()
    .from(subAccounts)
    .where(eq(subAccounts.accountId, accountId(db, '売掛金')))
    .all()

describe('書類の下書き', () => {
  it('金額は明細から計算し、送られてきた金額は数量と単価が無いときだけ使う', () => {
    const { db } = openBook()
    const id = createDocument(
      db,
      invoice({
        lines: [
          line(8000, { quantity: 12.5, amount: 1 }),
          line(0, { unitPrice: null, amount: 9600, taxRate: 8 }),
        ],
      }),
    )
    expect(getDocument(db, id)).toMatchObject({
      status: 'draft',
      subtotal: 109_600,
      taxTotal: 10_768,
      total: 120_368,
      lines: [{ amount: 100_000 }, { amount: 9600 }],
      totals: {
        rates: [
          { rate: 10, net: 100_000, tax: 10_000 },
          { rate: 8, net: 9600, tax: 768 },
        ],
        receivable: 120_368,
      },
    })
  })

  it('書きかけでも保存できる。空文字は未入力にする', () => {
    const { db } = openBook()
    const id = createDocument(db, {
      docType: 'invoice',
      docNo: '',
      subject: ' ',
      lines: [{ description: '' }],
    })
    expect(getDocument(db, id)).toMatchObject({
      docNo: null,
      subject: null,
      issueDate: null,
      total: 0,
      lines: [{ description: null, amount: 0 }],
    })
  })

  it('形の正しくない値は保存しない', () => {
    const { db } = openBook()
    const make = (over: Parameters<typeof invoice>[0]) => () => createDocument(db, invoice(over))
    expect(make({ lines: [line(1000, { taxRate: 5 })] })).toThrow(/税率/)
    expect(make({ lines: [line(1000.5)] })).toThrow(/単価は円単位/)
    expect(make({ lines: [line(1000, { quantity: 1.2345 })] })).toThrow(/小数第3位/)
    expect(make({ issueDate: '2026-02-30' })).toThrow(/請求書の日付/)
    expect(make({ docType: 'letter' as never })).toThrow(/docType/)
  })

  it('直すと明細ごと入れ替わる', () => {
    const { db } = openBook()
    const id = createDocument(db, invoice())
    updateDocument(
      db,
      id,
      invoice({ subject: '改訂', lines: [line(200_000), line(100_000, { taxRate: 8 })] }),
    )
    expect(getDocument(db, id)).toMatchObject({
      subject: '改訂',
      total: 328_000,
      lines: [{ lineNo: 1 }, { lineNo: 2 }],
    })
  })

  it('一覧は新しい順で、取引先の名前が付く。削除したものは出ないが、戻せる', () => {
    const { db } = openBook()
    const counterpartyId = createCounterparty(db, { name: '株式会社ソラノワ' })
    const old = createDocument(db, invoice({ issueDate: '2026-02-28' }))
    const recent = createDocument(db, invoice({ issueDate: '2026-03-31', counterpartyId }))
    expect(listDocuments(db).map((d) => [d.id, d.counterpartyName])).toEqual([
      [recent, '株式会社ソラノワ'],
      [old, null],
    ])
    voidDocument(db, recent)
    expect(listDocuments(db).map((d) => d.id)).toEqual([old])
    restoreDocument(db, recent)
    expect(getDocument(db, recent).status).toBe('draft')
  })

  it('番号・件名・取引先・合計の額で、種類によらず探せる', () => {
    const { db } = openBook()
    const counterpartyId = createCounterparty(db, { name: '株式会社ミナト製作所' })
    const a = createDocument(
      db,
      invoice({ docNo: '2026-041', subject: '保守 11月分', counterpartyId }),
    )
    const b = createDocument(
      db,
      invoice({
        docType: 'quote',
        docNo: 'Q-7',
        subject: 'Webサイト制作',
        lines: [line(55_000, { taxRate: null })],
      }),
    )
    const found = (q: string) => listDocuments(db, { q }).map((d) => d.id)
    expect(found('026-04')).toEqual([a])
    expect(found('みなと')).toEqual([a])
    expect(found('WEBサイト')).toEqual([b])
    expect(found('55,000')).toEqual([b])
    // 源泉徴収のある請求書は、一覧と紙面に出る請求額（110,000 − 10,210）でも、税込の合計でも見つかる。
    const withheld = createDocument(
      db,
      invoice({ docNo: '2026-042', lines: [line(100_000, { withholding: true })] }),
    )
    expect(found('99,790')).toEqual([withheld])
    expect(found('110,000')).toContain(withheld)
    expect(listDocuments(db, { limit: 1 })).toHaveLength(1)
  })
})

describe('請求書の売上計上（売掛金・税込経理）', () => {
  it('源泉なし: 売掛金と売上高に税込の総額を立て、摘要は何の売上かから書く', () => {
    const { db, fiscalYearId } = openBook()
    const id = createDocument(db, invoice())
    const r = issueInvoice(db, id)
    expect(r).toMatchObject({ grossTotal: 110_000, withholding: 0, receivable: 110_000 })
    expect(linesOf(db, r.entryId)).toEqual(['借方 売掛金 110000', '貸方 売上高 110000'])
    expect(
      db.select().from(journalEntries).where(eq(journalEntries.id, r.entryId)).get(),
    ).toMatchObject({
      source: 'invoice',
      status: 'confirmed',
      entryDate: '2026-03-31',
      description: 'システム保守（3月分）（請求書 2026-001）',
    })
    expect(getDocument(db, id)).toMatchObject({ status: 'issued', journalEntryId: r.entryId })
    expect(trialBalance(db, fiscalYearId).balanced).toBe(true)
  })

  it('源泉あり: 源泉所得税は事業主貸に分け、売掛金は差し引いた額にする', () => {
    const { db, fiscalYearId } = openBook()
    const r = issueInvoice(
      db,
      createDocument(db, invoice({ lines: [line(100_000, { withholding: true })] })),
    )
    expect(r).toMatchObject({ grossTotal: 110_000, withholding: 10_210, receivable: 99_790 })
    expect(linesOf(db, r.entryId)).toEqual([
      '借方 売掛金 99790',
      '借方 事業主貸 10210',
      '貸方 売上高 110000',
    ])
    expect(trialBalance(db, fiscalYearId).balanced).toBe(true)
  })

  it('税率ごとに売上の行を分け、輸出免税と対象外も税区分を分ける。値引きは同じ税率の売上から引く', () => {
    const { db } = openBook()
    const r = issueInvoice(
      db,
      createDocument(
        db,
        invoice({
          lines: [
            line(100_000),
            line(-10_000),
            line(50_000, { taxRate: 8 }),
            line(200_000, { taxRate: 0 }),
            line(3000, { taxRate: null }),
          ],
        }),
      ),
    )
    const sales = db
      .select({
        amount: journalLines.amount,
        tax: journalLines.taxAmount,
        code: taxCategories.code,
      })
      .from(journalLines)
      .innerJoin(taxCategories, eq(journalLines.taxCategoryId, taxCategories.id))
      .where(eq(journalLines.entryId, r.entryId))
      .all()
    expect(sales).toEqual(
      expect.arrayContaining([
        { amount: 99_000, tax: 9000, code: 'SALE_10' },
        { amount: 54_000, tax: 4000, code: 'SALE_8' },
        { amount: 200_000, tax: null, code: 'SALE_0' },
        { amount: 3000, tax: null, code: 'OUT' },
      ]),
    )
    expect(r.receivable).toBe(356_000)
  })

  it('請求書以外と、二重の計上は受け付けない。計上した書類は直せず、削除もできない', () => {
    const { db } = openBook()
    expect(() => issueInvoice(db, createDocument(db, invoice({ docType: 'quote' })))).toThrow(
      /請求書だけ/,
    )
    const id = createDocument(db, invoice())
    issueInvoice(db, id)
    expect(() => issueInvoice(db, id)).toThrow(/発行済み/)
    expect(() => updateDocument(db, id, invoice())).toThrow(/下書きに戻して/)
    expect(() => voidDocument(db, id)).toThrow(/下書きに戻して/)
  })

  it('仕訳を削除すると下書きに戻る', () => {
    const { db } = openBook()
    const id = createDocument(db, invoice())
    deleteEntry(db, issueInvoice(db, id).entryId)
    expect(getDocument(db, id)).toMatchObject({ status: 'draft', journalEntryId: null })
  })

  it('取引先があれば、取引先の名前の補助科目に立てる。入金も同じ補助科目を減らし、増やさない', () => {
    const { db } = openBook()
    const counterpartyId = createCounterparty(db, { name: '青葉商事株式会社' })
    const id = createDocument(db, invoice({ counterpartyId }))
    issueInvoice(db, id)
    collectPayment(db, { documentId: id, paymentDate: '2026-04-30' })
    expect(receivableSubs(db)).toMatchObject([{ name: '青葉商事株式会社', counterpartyId }])
    const receivable = db
      .select()
      .from(journalLines)
      .where(eq(journalLines.accountId, accountId(db, '売掛金')))
      .all()
    expect(receivable.map((l) => [l.side, l.subAccountId])).toEqual([
      ['debit', receivableSubs(db)[0].id],
      ['credit', receivableSubs(db)[0].id],
    ])
  })

  it('取引先が無ければ、補助科目を作らない', () => {
    const { db } = openBook()
    issueInvoice(db, createDocument(db, invoice()))
    expect(receivableSubs(db)).toEqual([])
  })
})

describe('請求書の入金', () => {
  const issued = (db: DataDb, over: Parameters<typeof invoice>[0] = {}): number => {
    const id = createDocument(db, invoice(over))
    issueInvoice(db, id)
    return id
  }

  it('口座と額を指定しなければ、請求額が普通預金に入ったものとして記帳する', () => {
    const { db, fiscalYearId } = openBook()
    const id = issued(db, { lines: [line(100_000, { withholding: true })] })
    const r = collectPayment(db, { documentId: id, paymentDate: '2026-04-30' })
    expect(r).toMatchObject({ amount: 99_790, fee: 0 })
    expect(linesOf(db, r.entryId)).toEqual(['借方 普通預金 99790', '貸方 売掛金 99790'])
    expect(getDocument(db, id)).toMatchObject({ status: 'collected', paymentDate: '2026-04-30' })
    expect(trialBalance(db, fiscalYearId).balanced).toBe(true)
    expect(() => collectPayment(db, { documentId: id, paymentDate: '2026-05-01' })).toThrow(
      /入金待ち/,
    )
  })

  it('請求額より少なければ、差額を支払手数料にする。現金でも受け取れる', () => {
    const { db } = openBook()
    const r = collectPayment(db, {
      documentId: issued(db),
      paymentDate: '2026-04-30',
      amount: 109_560,
      accountId: accountId(db, '現金'),
    })
    expect(r).toMatchObject({ amount: 109_560, fee: 440 })
    expect(linesOf(db, r.entryId)).toEqual([
      '借方 現金 109560',
      '貸方 売掛金 110000',
      '借方 支払手数料 440',
    ])
    expect(listDocuments(db).map((d) => getDocument(db, d.id).received)).toEqual([
      { amount: 109_560, withholding: 0, fee: 440, invoices: 1, from: 'here' },
    ])
  })

  it('請求書に書かなかった源泉徴収を引かれていれば、差額を源泉所得税にする', () => {
    const { db } = openBook()
    const r = collectPayment(db, {
      documentId: issued(db),
      paymentDate: '2026-04-30',
      amount: 99_790,
    })
    expect(r).toMatchObject({ amount: 99_790, withholding: 10_210, fee: 0 })
    expect(linesOf(db, r.entryId)).toEqual([
      '借方 普通預金 99790',
      '貸方 売掛金 110000',
      '借方 事業主貸 10210',
    ])
  })

  it('手数料や源泉徴収とは思えない差額と、請求額を超える入金は受け付けない', () => {
    const { db } = openBook()
    const documentId = issued(db)
    const pay = (amount: number) => () =>
      collectPayment(db, { documentId, paymentDate: '2026-04-30', amount })
    expect(pay(60_000)).toThrow(/50,000円少なく/)
    expect(pay(110_001)).toThrow(/請求額（110,000円）より多く/)
    expect(pay(0)).toThrow(/入金額/)
  })

  it('売上と入金の仕訳から、もとの請求書をたどれる', () => {
    const { db } = openBook()
    const id = createDocument(
      db,
      invoice({ counterpartyId: createCounterparty(db, { name: '合同会社ルポ' }) }),
    )
    const { entryId: sale } = issueInvoice(db, id)
    const { entryId } = collectPayment(db, { documentId: id, paymentDate: '2026-04-30' })
    expect(getEntry(db, sale).documents).toEqual([{ id, docNo: '2026-001', use: 'sale' }])
    expect(getEntry(db, entryId).documents).toEqual([{ id, docNo: '2026-001', use: 'payment' }])
  })

  it('入金を取り消すと、仕訳が消えて入金待ちに戻る', () => {
    const { db } = openBook()
    const id = issued(db)
    const { entryId } = collectPayment(db, { documentId: id, paymentDate: '2026-04-30' })
    cancelPayment(db, id)
    expect(getDocument(db, id)).toMatchObject({
      status: 'issued',
      paymentEntryId: null,
      paymentDate: null,
    })
    expect(db.select().from(journalEntries).where(eq(journalEntries.id, entryId)).all()).toEqual([])
    expect(() => cancelPayment(db, id)).toThrow(/入金の記録がありません/)
  })

  it('記録するときの初期値。期限を過ぎていれば日付は空、口座は前回と同じ', () => {
    const { db } = openBook()
    const deposit = accountId(db, '普通預金')
    const first = issued(db)
    expect(paymentDefaults(db, first, '2026-04-10')).toEqual({
      paymentDate: '2026-04-10',
      amount: 110_000,
      accountId: deposit,
      subAccountId: null,
      booked: null,
    })
    expect(paymentDefaults(db, first, '2026-04-30').paymentDate).toBe('2026-04-30')
    expect(paymentDefaults(db, first, '2026-05-10').paymentDate).toBeNull()
    // 取込を登録した口座があれば、そこに入ったものとする
    const { subAccountId } = registerService(db, { serviceKey: 'bank_ufj' })
    expect(paymentDefaults(db, first)).toMatchObject({ accountId: deposit, subAccountId })
    collectPayment(db, {
      documentId: first,
      paymentDate: '2026-04-30',
      accountId: accountId(db, '現金'),
    })
    expect(paymentDefaults(db, issued(db, { docNo: '2026-002' }))).toMatchObject({
      accountId: accountId(db, '現金'),
      subAccountId: null,
    })
  })

  it('下書きには入金を記録できない', () => {
    const { db } = openBook()
    expect(() =>
      collectPayment(db, { documentId: createDocument(db, invoice()), paymentDate: '2026-04-30' }),
    ).toThrow(/入金待ち/)
  })
})
