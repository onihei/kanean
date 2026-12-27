import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { fixedAssets, openingBalances } from '../../db/data/schema.js'
import { requireAccountIdByName } from '../../db/lookups.js'
import type { DataDb } from '../../db/router.js'
import { deleteEntry } from '../../journal/entries.js'
import { createManualEntry } from '../../journal/manualEntry.js'
import { shiftOpening } from '../../closing/openingBalances.js'
import { assetAccountChecks, assetRegister, purchaseCandidates, setNotAsset } from '../books.js'
import { disposeFixedAsset } from '../disposal.js'
import { postDepreciation } from '../posting.js'
import { createFixedAsset } from '../register.js'
import { asset, buy, closeYear, useBook, useDirectMethod, yearId } from './book.js'

const book = useBook()
const candidates = (db: DataDb) =>
  purchaseCandidates(db, yearId(db, 2024)).map((c) => [
    c.kind,
    c.accountName,
    c.amount,
    c.registered?.name ?? null,
  ])
/** 科目ごとの [帳簿, 台帳]。 */
const checks = (db: DataDb, year = 2024) =>
  Object.fromEntries(
    assetAccountChecks(db, yearId(db, year)).map((c) => [c.accountName, [c.books, c.register]]),
  )

describe('台帳に無い購入', () => {
  it('固定資産の科目に入れた購入と、経費に入れた10万円以上の購入を出す', () => {
    const db = book(2024)
    buy(db, '2024-02-01', '工具器具備品', 398_800)
    buy(db, '2024-03-01', '消耗品費', 100_000)
    buy(db, '2024-03-02', '消耗品費', 99_999)
    buy(db, '2024-03-03', '外注工賃', 500_000)
    buy(db, '2024-03-04', '土地', 9_000_000)
    expect(candidates(db)).toEqual([
      ['asset', '工具器具備品', 398_800, null],
      ['expense', '消耗品費', 100_000, null],
    ])
  })

  it('同じ科目・同じ額の資産が台帳にあれば出さない。1件ずつ対応させる', () => {
    const db = book(2024)
    buy(db, '2024-02-01', '工具器具備品', 200_000)
    buy(db, '2024-02-02', '工具器具備品', 200_000)
    createFixedAsset(db, asset(db, { acquisitionCost: 200_000, acquiredDate: '2024-02-01' }))
    expect(candidates(db)).toHaveLength(1)
    createFixedAsset(db, asset(db, { acquisitionCost: 200_000, acquiredDate: '2024-02-02' }))
    expect(candidates(db)).toEqual([])
  })

  it('1件の仕訳で2台買ったときは、登録した分を除いた残りを出す', () => {
    const db = book(2024)
    const entryId = buy(db, '2024-02-01', '工具器具備品', 500_000)
    createFixedAsset(
      db,
      asset(db, { name: 'PC', acquisitionCost: 300_000, acquiredDate: '2024-02-01' }),
      { purchase: { entryId, lineNo: 1 } },
    )
    expect(candidates(db)).toEqual([['asset', '工具器具備品', 200_000, null]])
    createFixedAsset(
      db,
      asset(db, { name: 'モニター', acquisitionCost: 200_000, acquiredDate: '2024-02-01' }),
      { purchase: { entryId, lineNo: 1 } },
    )
    expect(candidates(db)).toEqual([])
  })

  it('台帳にある資産と同じ額が経費に残っていれば、二重に経費になっていると知らせる', () => {
    const db = book(2024)
    buy(db, '2024-03-01', '消耗品費', 250_000)
    createFixedAsset(
      db,
      asset(db, { name: 'カメラ', acquisitionCost: 250_000, acquiredDate: '2024-03-01' }),
    )
    expect(candidates(db)).toEqual([['expense', '消耗品費', 250_000, 'カメラ']])
  })

  it('固定資産ではないと確かめた購入は外し、戻せる', () => {
    const db = book(2024)
    const entryId = buy(db, '2024-03-01', '消耗品費', 180_000)
    setNotAsset(db, yearId(db, 2024), entryId, true)
    expect(candidates(db)).toEqual([])
    setNotAsset(db, yearId(db, 2024), entryId, false)
    expect(candidates(db)).toHaveLength(1)
  })

  it('締めた年度の購入は、もう直せないので出さない', () => {
    const db = book(2024)
    buy(db, '2024-03-01', '消耗品費', 180_000)
    closeYear(db, 2024)
    expect(candidates(db)).toEqual([])
  })

  it('購入の仕訳を消しても、台帳の資産は残る（つながりだけ外す）', () => {
    const db = book(2024)
    const entryId = buy(db, '2024-03-01', '工具器具備品', 180_000)
    const id = createFixedAsset(
      db,
      asset(db, { acquisitionCost: 180_000, acquiredDate: '2024-03-01' }),
      { purchase: { entryId, lineNo: 1 } },
    )
    deleteEntry(db, entryId)
    expect(db.select().from(fixedAssets).where(eq(fixedAssets.id, id)).all()).toMatchObject([
      { purchaseEntryId: null },
    ])
  })
})

describe('帳簿の残高との照合', () => {
  it('間接法: 科目は取得価額、減価償却累計額はその年までの償却と合う', () => {
    const db = book(2024, 2025)
    buy(db, '2024-01-01', '工具器具備品', 1_000_000)
    createFixedAsset(db, asset(db))
    expect(checks(db)).toEqual({ 工具器具備品: [1_000_000, 1_000_000] })
    postDepreciation(db, yearId(db, 2024))
    expect(checks(db)).toEqual({
      工具器具備品: [1_000_000, 1_000_000],
      減価償却累計額: [200_000, 200_000],
    })
  })

  it('直接法: 科目が未償却残高と合う', () => {
    const db = book(2024)
    useDirectMethod(db)
    buy(db, '2024-01-01', '工具器具備品', 1_000_000)
    createFixedAsset(db, asset(db))
    postDepreciation(db, yearId(db, 2024))
    expect(checks(db)).toEqual({ 工具器具備品: [800_000, 800_000] })
  })

  it('この帳簿より前からある資産は、開始残高と突き合わせる', () => {
    const db = book(2025)
    const opening = (name: string, side: 'debit' | 'credit', amount: number) =>
      db
        .insert(openingBalances)
        .values({
          fiscalYearId: yearId(db, 2025),
          accountId: requireAccountIdByName(db, name),
          side,
          amount,
        })
        .run()
    createFixedAsset(db, asset(db, { opening: { year: 2025, bookValue: 700_000 as never } }))
    expect(checks(db, 2025)).toEqual({ 工具器具備品: [0, 1_000_000], 減価償却累計額: [0, 300_000] })
    opening('工具器具備品', 'debit', 1_000_000)
    opening('減価償却累計額', 'credit', 300_000)
    expect(checks(db, 2025)).toEqual({
      工具器具備品: [1_000_000, 1_000_000],
      減価償却累計額: [300_000, 300_000],
    })
  })

  describe('開始残高を台帳に合わせる', () => {
    const open = (db: DataDb, name: string, side: 'debit' | 'credit', amount: number) =>
      db
        .insert(openingBalances)
        .values({
          fiscalYearId: yearId(db, 2025),
          accountId: requireAccountIdByName(db, name),
          side,
          amount,
        })
        .run()
    const shifts = (db: DataDb) => assetRegister(db, yearId(db, 2025)).openingShifts
    const named = (db: DataDb) =>
      shifts(db).map((s) => [
        s.accountId === requireAccountIdByName(db, '工具器具備品')
          ? '工具器具備品'
          : '減価償却累計額',
        s.delta,
      ])

    it('帳簿価額だけを入れてあれば、取得価額と減価償却累計額に分ける', () => {
      const db = book(2025)
      open(db, '工具器具備品', 'debit', 700_000)
      createFixedAsset(db, asset(db, { opening: { year: 2025, bookValue: 700_000 as never } }))
      expect(named(db)).toEqual([
        ['工具器具備品', 300_000],
        ['減価償却累計額', -300_000],
      ])
      shiftOpening(db, yearId(db, 2025), shifts(db))
      expect(checks(db, 2025)).toEqual({
        工具器具備品: [1_000_000, 1_000_000],
        減価償却累計額: [300_000, 300_000],
      })
      expect(shifts(db)).toEqual([])
    })

    it('何も入れていなければ、台帳の額を入れる', () => {
      const db = book(2025)
      createFixedAsset(db, asset(db, { opening: { year: 2025, bookValue: 700_000 as never } }))
      expect(named(db)).toEqual([
        ['工具器具備品', 1_000_000],
        ['減価償却累計額', -300_000],
      ])
    })

    it('取得価額だけを入れてあれば、減価償却累計額を足す', () => {
      const db = book(2025)
      open(db, '工具器具備品', 'debit', 1_000_000)
      createFixedAsset(db, asset(db, { opening: { year: 2025, bookValue: 700_000 as never } }))
      expect(named(db)).toEqual([['減価償却累計額', -300_000]])
    })

    it('前の会計ソフトと端数処理が違って1円ずれた帳簿価額も、入れてある額のまま分ける', () => {
      const db = book(2025)
      // 352,000円・4年を2023年9月から。1年ごとに切り上げると、2024年末は 234,666円。
      open(db, '工具器具備品', 'debit', 234_667)
      createFixedAsset(
        db,
        asset(db, { acquisitionCost: 352_000, acquiredDate: '2023-09-05', usefulLife: 4 }),
      )
      expect(named(db)).toEqual([
        ['工具器具備品', 117_333],
        ['減価償却累計額', -117_333],
      ])
      shiftOpening(db, yearId(db, 2025), shifts(db))
      expect(shifts(db)).toEqual([])
      expect(
        assetAccountChecks(db, yearId(db, 2025)).map((c) => [
          c.accountName,
          c.books,
          c.register,
          c.slack,
        ]),
      ).toEqual([
        ['工具器具備品', 352_000, 352_000, 0],
        ['減価償却累計額', 117_333, 117_334, 2 + 1],
      ])
    })

    it('直接法なら、帳簿価額のままでよい', () => {
      const db = book(2025)
      useDirectMethod(db)
      open(db, '工具器具備品', 'debit', 234_667)
      createFixedAsset(
        db,
        asset(db, { acquisitionCost: 352_000, acquiredDate: '2023-09-05', usefulLife: 4 }),
      )
      expect(shifts(db)).toEqual([])
      expect(assetAccountChecks(db, yearId(db, 2025))).toMatchObject([
        { accountName: '工具器具備品', books: 234_667, register: 234_666, opening: { slack: 2 } },
      ])
    })

    it('帳簿価額とも取得価額とも違う額なら、どちらが正しいか決められないので、合わせにいかない', () => {
      const db = book(2025)
      open(db, '工具器具備品', 'debit', 600_000)
      createFixedAsset(db, asset(db, { opening: { year: 2025, bookValue: 700_000 as never } }))
      expect(shifts(db)).toEqual([])
      expect(assetAccountChecks(db, yearId(db, 2025))[0].opening).toEqual({
        books: 600_000,
        register: 1_000_000,
        bookValue: 700_000,
        slack: 0,
      })
    })

    it('減価償却累計額が台帳と違う額で入っていれば、合わせにいかない', () => {
      const db = book(2025)
      open(db, '工具器具備品', 'debit', 1_000_000)
      open(db, '減価償却累計額', 'credit', 100_000)
      createFixedAsset(db, asset(db, { opening: { year: 2025, bookValue: 700_000 as never } }))
      expect(shifts(db)).toEqual([])
    })

    it('直接法なら、帳簿価額だけを入れる', () => {
      const db = book(2025)
      useDirectMethod(db)
      createFixedAsset(db, asset(db, { opening: { year: 2025, bookValue: 700_000 as never } }))
      expect(named(db)).toEqual([['工具器具備品', 700_000]])
    })

    it('この年に買った資産と、前の年度から引き継いだ残高には、口を出さない', () => {
      const bought = book(2025)
      createFixedAsset(bought, asset(bought, { acquiredDate: '2025-04-01' }))
      expect(shifts(bought)).toEqual([])
      const carried = book(2024, 2025)
      createFixedAsset(carried, asset(carried))
      expect(shifts(carried)).toEqual([])
    })
  })

  it('除却した資産は、どちらからも消える', () => {
    const db = book(2024)
    buy(db, '2024-01-01', '工具器具備品', 1_000_000)
    disposeFixedAsset(db, createFixedAsset(db, asset(db)), {
      kind: 'retirement',
      date: '2024-06-30',
    })
    expect(checks(db)).toEqual({})
  })

  it('台帳に無い分は、差として残る', () => {
    const db = book(2024)
    createManualEntry(db, {
      entryDate: '2024-05-01',
      lines: [
        { side: 'debit', accountId: requireAccountIdByName(db, '車両運搬具'), amount: 600_000 },
        { side: 'credit', accountId: requireAccountIdByName(db, '普通預金'), amount: 600_000 },
      ],
    })
    expect(checks(db)).toEqual({ 車両運搬具: [600_000, 0] })
  })
})
