import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { DbRouter, type DataDb } from '../../db/router.js'
import { seedDataPlane } from '../../db/data/seed.js'
import { accounts, fiscalYears, journalEntries, openingBalances } from '../../db/data/schema.js'
import { filingPrecheck } from '../../filing/service.js'
import { deleteEntry } from '../../journal/entries.js'
import { createManualEntry } from '../../journal/manualEntry.js'
import { registerService } from '../../masters/services.js'
import { createSubAccount } from '../../masters/subAccounts.js'
import { oddBalances } from '../oddBalances.js'
import { openNextFiscalYear } from '../rollover.js'
import { postStock } from '../stock.js'

let tmp: string
let db: DataDb
let fyId: number

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-odd-'))
  process.env.DATA_DIR = tmp
  db = new DbRouter().bookDb('u_odd')
  seedDataPlane(db)
  fyId = db
    .insert(fiscalYears)
    .values({ startDate: '2026-01-01', endDate: '2026-12-31', status: 'open', createdAt: 'x' })
    .returning()
    .all()[0].id
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

const account = (name: string): number =>
  db.select().from(accounts).where(eq(accounts.name, name)).all()[0].id
const post = (date: string, debit: string, credit: string, amount: number): number =>
  createManualEntry(db, {
    fiscalYearId: fyId,
    entryDate: date,
    lines: [
      { side: 'debit', accountId: account(debit), amount },
      { side: 'credit', accountId: account(credit), amount },
    ],
  })
/** 補助科目を付けた仕訳。 */
const postSub = (
  date: string,
  debit: [string, number?],
  credit: [string, number?],
  amount: number,
): number =>
  createManualEntry(db, {
    fiscalYearId: fyId,
    entryDate: date,
    lines: [
      { side: 'debit', accountId: account(debit[0]), subAccountId: debit[1], amount },
      { side: 'credit', accountId: account(credit[0]), subAccountId: credit[1], amount },
    ],
  })
const sub = (accountName: string, name: string): number =>
  createSubAccount(db, { accountId: account(accountName), name })
const titles = (): string[] => oddBalances(db, fyId).map((o) => o.title)

describe('oddBalances', () => {
  it('入金だけ入って売上の抜けた売掛金を、考えられる原因と一緒に知らせる', () => {
    post('2026-05-31', '普通預金', '売掛金', 128_000)
    expect(oddBalances(db, fyId)).toEqual([
      {
        accountId: account('売掛金'),
        subAccountId: null,
        balance: -128_000,
        title: '売掛金がマイナスになっています（△128,000円）',
        detail:
          '入金だけが入っていて、売上の仕訳が抜けているかもしれません。前の年の売上なら、開始残高に入れます',
      },
    ])
    post('2026-04-30', '売掛金', '売上高', 128_000)
    expect(titles()).toEqual([])
  })

  it('前の年度の帳簿があれば、開始残高は自動で入るので案内しない', () => {
    db.insert(fiscalYears)
      .values({ startDate: '2025-01-01', endDate: '2025-12-31', status: 'closed', createdAt: 'x' })
      .run()
    post('2026-05-31', '普通預金', '売掛金', 128_000)
    expect(oddBalances(db, fyId)[0].detail).toBe(
      '入金だけが入っていて、売上の仕訳が抜けているかもしれません',
    )
  })

  it('カードは、ほかの未払金の残高に隠れないように1枚ずつ見る', () => {
    const card = registerService(db, { serviceKey: 'card_mufg_visa' }).subAccountId
    db.insert(openingBalances)
      .values({
        fiscalYearId: fyId,
        accountId: account('普通預金'),
        side: 'debit',
        amount: 900_000,
      })
      .run()
    post('2026-02-01', '消耗品費', '未払金', 300_000)
    createManualEntry(db, {
      fiscalYearId: fyId,
      entryDate: '2026-02-10',
      lines: [
        { side: 'debit', accountId: account('未払金'), subAccountId: card, amount: 42_000 },
        { side: 'credit', accountId: account('普通預金'), amount: 42_000 },
      ],
    })
    expect(oddBalances(db, fyId)).toMatchObject([
      { accountId: account('未払金'), subAccountId: card, balance: -42_000 },
    ])
    expect(titles()[0]).toContain('の未払金がマイナスになっています（△42,000円）')
    expect(oddBalances(db, fyId)[0].detail).toBe(
      '引き落としだけが入っていて、利用明細の取り込みが抜けているかもしれません。前の年の利用分なら、開始残高に入れます',
    )
  })

  it('取引先を付けずに入れた入金は、ほかの取引先の売掛金の残高に隠さない', () => {
    postSub('2026-04-30', ['売掛金', sub('売掛金', '株式会社ミナト')], ['売上高'], 297_000)
    post('2026-06-30', '普通預金', '売掛金', 88_000)
    expect(oddBalances(db, fyId)).toEqual([
      {
        accountId: account('売掛金'),
        subAccountId: 0,
        balance: -88_000,
        title: '補助科目なしの売掛金がマイナスになっています（△88,000円）',
        detail:
          'どの取引先からの入金かが決まっていません。元帳から仕訳を開き、補助科目で取引先を選びます',
      },
    ])
  })

  it('取引先を付けずに入れた売上が残っていれば、マイナスの取引先の分がその中にあるかもしれないと知らせる', () => {
    const minato = sub('売掛金', '株式会社ミナト')
    db.insert(openingBalances)
      .values({ fiscalYearId: fyId, accountId: account('売掛金'), side: 'debit', amount: 500_000 })
      .run()
    postSub('2026-01-31', ['普通預金'], ['売掛金', minato], 88_000)
    expect(oddBalances(db, fyId)).toMatchObject([
      {
        subAccountId: minato,
        title: '株式会社ミナトの売掛金がマイナスになっています（△88,000円）',
        detail:
          '補助科目なしの売掛金が500,000円あります。その中に、この分が入っているかもしれません',
      },
    ])
  })

  it('マイナスの相手が多いときは、1行にまとめる', () => {
    db.insert(openingBalances)
      .values({ fiscalYearId: fyId, accountId: account('売掛金'), side: 'debit', amount: 900_000 })
      .run()
    for (const [i, name] of ['アオバ', 'イズミ', 'ウミノ', 'エノキ'].entries())
      postSub(`2026-01-1${i}`, ['普通預金'], ['売掛金', sub('売掛金', name)], 10_000)
    expect(oddBalances(db, fyId)).toEqual([
      {
        accountId: account('売掛金'),
        subAccountId: null,
        balance: -40_000,
        title: '売掛金の補助科目4つがマイナスになっています（△40,000円）',
        detail:
          'アオバ、イズミなどです。補助科目を付けずに入れた分があれば、どの補助科目の分かを仕訳か開始残高で選びます',
      },
    ])
  })

  it('預金の補助科目なしの分は、口座の残高の点検に任せて知らせない', () => {
    const ufj = registerService(db, { serviceKey: 'bank_ufj' }).subAccountId
    db.insert(openingBalances)
      .values({
        fiscalYearId: fyId,
        accountId: account('普通預金'),
        subAccountId: ufj,
        side: 'debit',
        amount: 300_000,
      })
      .run()
    post('2026-02-01', '消耗品費', '普通預金', 5_000)
    expect(titles()).toEqual([])
  })

  it('現金は、年末に戻っていても、マイナスになった最初の日を知らせる', () => {
    post('2026-02-01', '現金', '普通預金', 10_000)
    post('2026-07-03', '消耗品費', '現金', 12_300)
    post('2026-07-03', '現金', '事業主借', 1_000) // 同じ日の出入りは、まとめて見る
    post('2026-08-01', '現金', '事業主借', 50_000)
    db.insert(openingBalances)
      .values({
        fiscalYearId: fyId,
        accountId: account('普通預金'),
        side: 'debit',
        amount: 100_000,
      })
      .run()
    expect(titles()).toEqual(['現金が7月3日にマイナスになっています（△1,300円）'])
  })

  it('確認待ちの仕訳を確定すれば直るものは、知らせない', () => {
    post('2026-05-31', '普通預金', '売掛金', 128_000)
    const sale = post('2026-04-30', '売掛金', '売上高', 128_000)
    db.update(journalEntries).set({ status: 'draft' }).where(eq(journalEntries.id, sale)).run()
    expect(titles()).toEqual([])
  })

  it('締めていない前の年度の確認待ちを確定すれば直るものも、知らせない', () => {
    const card = sub('未払金', '三菱UFJ-VISA')
    const used = postSub('2026-12-20', ['消耗品費'], ['未払金', card], 84_475)
    db.update(journalEntries).set({ status: 'draft' }).where(eq(journalEntries.id, used)).run()
    fyId = openNextFiscalYear(db).id
    postSub('2027-01-12', ['未払金', card], ['事業主借'], 84_475)
    expect(titles()).toEqual([])
    deleteEntry(db, used)
    expect(titles()).toEqual(['三菱UFJ-VISAの未払金がマイナスになっています（△84,475円）'])
  })

  it('確認待ちの仕訳だけがマイナスにするものは、元帳で確かめられないので、確定してから知らせる', () => {
    const paid = post('2026-07-03', '消耗品費', '現金', 12_300)
    db.update(journalEntries).set({ status: 'draft' }).where(eq(journalEntries.id, paid)).run()
    expect(titles()).toEqual([])
    db.update(journalEntries).set({ status: 'confirmed' }).where(eq(journalEntries.id, paid)).run()
    expect(titles()).toEqual(['現金が7月3日にマイナスになっています（△12,300円）'])
  })

  it('費用は合計がマイナスのときに知らせ、値引・事業主勘定・減価償却累計額は対象にしない', () => {
    db.insert(openingBalances)
      .values({
        fiscalYearId: fyId,
        accountId: account('普通預金'),
        side: 'debit',
        amount: 900_000,
      })
      .run()
    post('2026-03-01', '普通預金', '通信費', 3_200)
    post('2026-03-02', '売上値引・返品', '普通預金', 5_000)
    post('2026-03-03', '事業主貸', '普通預金', 20_000)
    post('2026-12-31', '減価償却費', '減価償却累計額', 80_000)
    expect(titles()).toEqual(['通信費の合計がマイナスになっています（△3,200円）'])
  })

  it('費用の返金を補助科目なしで入れても、科目の合計がマイナスでなければ知らせない', () => {
    postSub('2026-03-10', ['通信費', sub('通信費', '携帯電話')], ['現金'], 10_000)
    post('2026-01-05', '現金', '事業主借', 50_000)
    post('2026-04-10', '現金', '通信費', 3_000)
    expect(titles()).toEqual([])
  })

  it('棚卸の仕訳は、期末の在庫を売上原価から引く正しい仕訳なので、知らせない', () => {
    postStock(db, fyId, [{ accountId: account('商品'), amount: 300_000 }])
    expect(titles()).toEqual([])
  })

  it('申告前の点検に、元帳を開く科目と一緒に出す', () => {
    post('2026-05-31', '普通預金', '売掛金', 128_000)
    const issue = filingPrecheck(db, fyId).issues.find((i) => i.code === 'balance_below_zero')
    expect(issue).toMatchObject({
      level: 'warning',
      screen: 'trial',
      ledger: { accountId: account('売掛金'), subAccountId: null },
    })
    expect(issue?.message).toContain(
      '売掛金がマイナスになっています（△128,000円）。入金だけが入っていて',
    )
  })

  it('消費税の納付を似た名前の科目に入れたら、直し方を知らせる', () => {
    post('2026-03-31', '仮払消費税', '普通預金', 33_000)
    post('2026-08-31', '未払消費税', '事業主借', 20_000)
    expect(oddBalances(db, fyId).filter((o) => o.title.includes('消費税'))).toEqual([
      expect.objectContaining({
        title: '仮払消費税に残高があります（33,000円）',
        detail: expect.stringContaining('「租税公課」に直します'),
      }),
      expect.objectContaining({
        title: '未払消費税がマイナスになっています（△20,000円）',
        detail: expect.stringMatching(/「租税公課」に直します.*開始残高/),
      }),
    ])
    post('2026-04-01', '租税公課', '仮払消費税', 33_000)
    expect(titles().some((title) => title.includes('仮払消費税'))).toBe(false)
  })
})
