import { describe, expect, it } from 'vitest'
import type { DataDb } from '../../db/router.js'
import { counterparties } from '../../db/data/schema.js'
import { createDocument, getDocument, voidDocument } from '../documents.js'
import { issueInvoice } from '../invoicing.js'
import { billingInterval, continueInvoices, dueInvoices } from '../recurring.js'
import { invoice, line, openBook, useTempData } from './book.js'

useTempData()

const TODAY = '2026-12-27'
const customer = (db: DataDb, name: string): number =>
  db.insert(counterparties).values({ name, createdAt: 'x', updatedAt: 'x' }).returning().get().id
const bill = (
  db: DataDb,
  counterpartyId: number,
  issueDate: string,
  subject: string | null,
  amount = 100_000,
): number => {
  const id = createDocument(
    db,
    invoice({
      counterpartyId,
      issueDate,
      revenueRecognitionDate: issueDate,
      subject,
      docNo: `${counterpartyId}-${issueDate}`,
      lines: [line(amount)],
    }),
  )
  issueInvoice(db, id)
  return id
}

describe('決まった請求の間隔', () => {
  it('2か月続いていれば毎月。それより長い間隔は、2回続いてから決まった請求と見る', () => {
    expect(billingInterval(['2026-11-25', '2026-10-25'])).toBe(1)
    expect(billingInterval(['2026-10-20', '2026-08-20', '2026-06-20'])).toBe(2)
    expect(billingInterval(['2026-10-20', '2026-07-20'])).toBeNull()
    expect(billingInterval(['2026-10-20', '2026-07-20', '2026-06-20'])).toBeNull()
    expect(billingInterval(['2026-11-25'])).toBeNull()
  })
  it('同じ月に2枚出していても、間隔は月で数える', () => {
    expect(billingInterval(['2026-11-25', '2026-11-10', '2026-10-25'])).toBe(1)
  })
})

describe('まだ作っていない請求書', () => {
  it('毎月の相手に今月の分が無ければ、前回の続きを知らせる', () => {
    const { db } = openBook()
    const a = customer(db, '株式会社ソラノワ')
    bill(db, a, '2026-10-25', '技術顧問 10月分')
    const last = bill(db, a, '2026-11-25', '技術顧問 11月分')
    expect(dueInvoices(db, TODAY)).toEqual([
      {
        fromId: last,
        counterpartyName: '株式会社ソラノワ',
        subject: '技術顧問 12月分',
        issueDate: '2026-12-25',
        amount: 110_000,
      },
    ])
    // 早すぎるうちは知らせず、ずっと過ぎたら、もう続いていないものとする。
    expect(dueInvoices(db, '2026-12-17')).toEqual([])
    expect(dueInvoices(db, '2026-12-18')).toHaveLength(1)
    expect(dueInvoices(db, '2027-02-09')).toEqual([])
  })

  it('遅れて作っても、抜けている月の分を作る（今の月へ飛ばない）', () => {
    const { db } = openBook()
    const a = customer(db, '株式会社ソラノワ')
    bill(db, a, '2026-10-31', '技術顧問 10月分')
    const last = bill(db, a, '2026-11-30', '技術顧問 11月分')
    expect(dueInvoices(db, '2027-01-26')).toEqual([
      expect.objectContaining({ subject: '技術顧問 12月分', issueDate: '2026-12-31' }),
    ])
    const [id] = continueInvoices(db, [last], '2027-01-26')
    expect(getDocument(db, id)).toMatchObject({
      subject: '技術顧問 12月分',
      issueDate: '2026-12-31',
      revenueRecognitionDate: '2026-12-31',
      dueDate: '2027-01-31',
    })
    // 続けて押しても、二重には作らない。
    expect(continueInvoices(db, [last], '2027-01-26')).toEqual([])
  })

  it('件名を少し変えて出してあれば、まだ出していないとは言わない', () => {
    const { db } = openBook()
    const a = customer(db, '株式会社カナタ出版')
    for (const month of ['06', '08', '10'])
      bill(db, a, `2026-${month}-20`, `連載 原稿料 ${Number(month) - 1}・${Number(month)}月号`)
    expect(dueInvoices(db, TODAY)).toHaveLength(1)
    const renamed = createDocument(
      db,
      invoice({
        counterpartyId: a,
        issueDate: '2026-12-20',
        subject: '「現場の設計」連載原稿',
        lines: [line(100_000)],
      }),
    )
    expect(dueInvoices(db, TODAY)).toEqual([])
    voidDocument(db, renamed)
    // 額も違えば、別の仕事の請求と見る。
    createDocument(
      db,
      invoice({
        counterpartyId: a,
        issueDate: '2026-12-20',
        subject: '講演',
        lines: [line(50_000)],
      }),
    )
    expect(dueInvoices(db, TODAY)).toHaveLength(1)
    // 「11月・12月号」と「11・12月号」の違いは、同じ名前と見る。
    createDocument(
      db,
      invoice({
        counterpartyId: a,
        issueDate: '2026-12-20',
        subject: '連載 原稿料 11月・12月号',
        lines: [line(80_000)],
      }),
    )
    expect(dueInvoices(db, TODAY)).toEqual([])
  })

  it('1度きりの仕事と、もう下書きがあるものは知らせない', () => {
    const { db } = openBook()
    const a = customer(db, '一般社団法人みちくさ')
    bill(db, a, '2026-11-20', '予約サイト改修')
    const b = customer(db, '合同会社ルポ')
    bill(db, b, '2026-10-25', '保守 10月分')
    bill(db, b, '2026-11-25', '保守 11月分')
    const draft = createDocument(
      db,
      invoice({ counterpartyId: b, issueDate: '2026-12-25', subject: '保守 12月分' }),
    )
    expect(dueInvoices(db, TODAY)).toEqual([])
    voidDocument(db, draft)
    expect(dueInvoices(db, TODAY)).toHaveLength(1)
  })

  it('同じ相手でも、別の仕事の請求は別々に見る', () => {
    const { db } = openBook()
    const a = customer(db, '株式会社ミナト製作所')
    for (const month of [10, 11]) {
      bill(db, a, `2026-${month}-25`, `開発 ${month}月分`)
      bill(db, a, `2026-${month}-25`, `保守 ${month}月分`)
    }
    bill(db, a, '2026-12-25', '開発 12月分')
    expect(dueInvoices(db, TODAY).map((d) => d.subject)).toEqual(['保守 12月分'])
  })

  it('選んだものの下書きを、続きの番号で作る', () => {
    const { db } = openBook()
    const ids = ['株式会社ソラノワ', '合同会社ルポ'].map((name) => {
      const c = customer(db, name)
      bill(db, c, '2026-10-25', '顧問 10月分')
      return bill(db, c, '2026-11-25', '顧問 11月分')
    })
    const made = continueInvoices(db, ids, TODAY).map((id) => getDocument(db, id))
    expect(
      made.map((d) => [d.status, d.counterpartyName, d.subject, d.issueDate, d.total]),
    ).toEqual([
      ['draft', '株式会社ソラノワ', '顧問 12月分', '2026-12-25', 110_000],
      ['draft', '合同会社ルポ', '顧問 12月分', '2026-12-25', 110_000],
    ])
    expect(new Set(made.map((d) => d.docNo)).size).toBe(2)
    expect(dueInvoices(db, TODAY)).toEqual([])
  })
})
