import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { depreciationEntries, fixedAssets, journalEntries } from '../../db/data/schema.js'
import { requireAccountIdByName } from '../../db/lookups.js'
import type { DataDb } from '../../db/router.js'
import { deleteEntry } from '../../journal/entries.js'
import { createManualEntry } from '../../journal/manualEntry.js'
import { depreciationBreakdown } from '../../reports/breakdowns.js'
import { assetAccountChecks, assetRegister } from '../books.js'
import { syncOutsideDepreciation } from '../outside.js'
import { cancelDepreciation, depreciationState, postDepreciation } from '../posting.js'
import { createFixedAsset, fixedAssetSchedule, updateFixedAsset } from '../register.js'
import { asset, closeYear, entriesBy, useBook, useDirectMethod, yearId } from './book.js'

const book = useBook()

type Line = [side: '借' | '貸', account: string, amount: number]
/** 台帳からではなく入れた償却の仕訳。 */
const outside = (db: DataDb, year: number, ...lines: Line[]): number =>
  createManualEntry(db, {
    entryDate: `${year}-12-31`,
    description: '減価償却',
    lines: lines.map(([side, account, amount]) => ({
      side: side === '借' ? 'debit' : 'credit',
      accountId: requireAccountIdByName(db, account),
      amount,
    })),
  })
/** 家事で7割使う車（2024年7月に132万円・4年）と、パソコン（2023年9月に35.2万円・4年）。 */
const car = (db: DataDb) =>
  asset(db, {
    name: '車',
    account: '車両運搬具',
    acquisitionCost: 1_320_000,
    acquiredDate: '2024-07-10',
    usefulLife: 4,
    businessUseRatio: 30,
  })
const computer = (db: DataDb) =>
  asset(db, {
    name: 'パソコン',
    acquisitionCost: 352_000,
    acquiredDate: '2023-09-05',
    usefulLife: 4,
  })
/** 参照したときの状態。 */
const state = (db: DataDb, year = 2025) => {
  syncOutsideDepreciation(db)
  return depreciationState(db, yearId(db, year))
}

describe('台帳からではなく入れた、減価償却の仕訳', () => {
  it('台帳の計算と同じ額なら台帳の償却とみなし、台帳からは入れない', () => {
    const db = book(2025)
    useDirectMethod(db)
    const first = outside(
      db,
      2025,
      ['借', '減価償却費', 99_000],
      ['借', '事業主貸', 231_000],
      ['貸', '車両運搬具', 330_000],
    )
    outside(db, 2025, ['借', '減価償却費', 88_000], ['貸', '工具器具備品', 88_000])
    expect(state(db).outside).toMatchObject({
      matched: { count: 0 },
      others: [{ id: first, amount: 99_000, only: true }, { amount: 88_000 }],
    })

    const id = createFixedAsset(db, car(db))
    createFixedAsset(db, computer(db))
    expect(state(db)).toMatchObject({
      count: 0,
      amount: 0,
      bookedAmount: null,
      upToDate: true,
      outside: { matched: { count: 2, amount: 187_000 }, others: [] },
    })
    expect(postDepreciation(db, yearId(db, 2025)).posted).toBe(0)
    expect(entriesBy(db, 'depreciation')).toEqual([])
    // 決算書の内訳・台帳の「帳簿に入れた」・科目の残高も、その仕訳で数える。
    expect(depreciationBreakdown(db, yearId(db, 2025))).toMatchObject({
      rows: [
        { name: '車', businessAmount: 99_000 },
        { name: 'パソコン', businessAmount: 88_000 },
      ],
      businessAmountTotal: 187_000,
    })
    expect(fixedAssetSchedule(db, id, 2025).years.find((y) => y.year === 2025)).toMatchObject({
      booked: true,
      depreciationAmount: 330_000,
    })
    expect(
      assetAccountChecks(db, yearId(db, 2025)).map((c) => [c.accountName, c.books - c.register]),
    ).toEqual([
      ['車両運搬具', -1_155_000],
      ['工具器具備品', -234_666],
    ])
  })

  it('端数処理が違って1円ずれていても同じとみなし、続きの年は、入れてある額から計算する', () => {
    const db = book(2025, 2026)
    // 切り捨てで計算するソフトの額（1,000,001円・3年の定額法 0.334 → 334,000.33…。台帳は 334,001円）。
    const id = createFixedAsset(
      db,
      asset(db, { acquisitionCost: 1_000_001, acquiredDate: '2025-01-01', usefulLife: 3 }),
    )
    outside(db, 2025, ['借', '減価償却費', 334_000], ['貸', '減価償却累計額', 334_000])
    expect(state(db).outside.matched).toEqual({ count: 1, amount: 334_000 })
    expect(
      fixedAssetSchedule(db, id, 2026).years.map((y) => [
        y.year,
        y.depreciationAmount,
        y.closingBookValue,
      ]),
    ).toEqual([
      [2025, 334_000, 666_001],
      [2026, 334_001, 332_000],
      [2027, 331_999, 1],
    ])
  })

  it('1本の仕訳にまとめてあっても、家事分を別の仕訳で引いてあっても、合計が同じなら台帳の償却とみなす', () => {
    const db = book(2025)
    createFixedAsset(db, car(db))
    createFixedAsset(db, computer(db))
    outside(db, 2025, ['借', '減価償却費', 418_000], ['貸', '減価償却累計額', 418_000])
    outside(db, 2025, ['借', '事業主貸', 231_000], ['貸', '減価償却費', 231_000])
    expect(state(db).outside).toEqual({ matched: { count: 2, amount: 187_000 }, others: [] })
    expect(depreciationBreakdown(db, yearId(db, 2025)).businessAmountTotal).toBe(187_000)
  })

  it('額が違えば結び付けず、どちらを使うか決めるまで入れない。入れ替えると、前の仕訳は消える', () => {
    const db = book(2025)
    createFixedAsset(db, computer(db))
    outside(db, 2025, ['借', '減価償却費', 70_000], ['貸', '減価償却累計額', 70_000])
    expect(state(db)).toMatchObject({
      count: 1,
      amount: 88_000,
      outside: { matched: { count: 0 }, others: [{ amount: 70_000 }] },
    })
    expect(() => postDepreciation(db, yearId(db, 2025))).toThrow('ほかに1件入っています')
    expect(postDepreciation(db, yearId(db, 2025), 'replace').totalBusinessAmount).toBe(88_000)
    expect(db.select().from(journalEntries).all()).toHaveLength(1)
    expect(state(db)).toMatchObject({
      bookedAmount: 88_000,
      upToDate: true,
      outside: { others: [] },
    })
  })

  it('台帳に無い資産の償却なら、残したまま台帳の分も入れられる', () => {
    const db = book(2025)
    createFixedAsset(db, computer(db))
    outside(db, 2025, ['借', '減価償却費', 70_000], ['貸', '減価償却累計額', 70_000])
    postDepreciation(db, yearId(db, 2025), 'keep')
    expect(state(db)).toMatchObject({
      bookedAmount: 88_000,
      upToDate: true,
      outside: { others: [{ amount: 70_000 }] },
    })
  })

  it('償却のほかの科目も混ざった仕訳は、入れ替えられない', () => {
    const db = book(2025)
    createFixedAsset(db, computer(db))
    outside(
      db,
      2025,
      ['借', '減価償却費', 70_000],
      ['借', '消耗品費', 500],
      ['貸', '減価償却累計額', 70_000],
      ['貸', '現金', 500],
    )
    expect(() => postDepreciation(db, yearId(db, 2025), 'replace')).toThrow('入れ替えられません')
    expect(db.select().from(journalEntries).all()).toHaveLength(1)
  })

  it('台帳から入れたあとに同じ償却の仕訳が入ったら、二重と知らせる。台帳の分を取り消すと、残ったほうが台帳の償却になる', () => {
    const db = book(2025)
    createFixedAsset(db, computer(db))
    postDepreciation(db, yearId(db, 2025))
    outside(db, 2025, ['借', '減価償却費', 88_000], ['貸', '減価償却累計額', 88_000])
    expect(state(db)).toMatchObject({
      bookedAmount: 88_000,
      outside: { matched: { count: 0 }, others: [{ amount: 88_000 }] },
    })
    cancelDepreciation(db, yearId(db, 2025))
    expect(state(db)).toMatchObject({
      count: 0,
      bookedAmount: null,
      upToDate: true,
      outside: { matched: { count: 1, amount: 88_000 }, others: [] },
    })
  })

  it('台帳の条件や仕訳があとから変わったら、結び付けも合わせ直す', () => {
    const db = book(2025)
    const id = createFixedAsset(db, computer(db))
    const entry = outside(db, 2025, ['借', '減価償却費', 88_000], ['貸', '減価償却累計額', 88_000])
    expect(state(db).outside.matched.count).toBe(1)
    updateFixedAsset(db, id, { ...computer(db), businessUseRatio: 50 })
    expect(state(db)).toMatchObject({
      count: 1,
      amount: 44_000,
      outside: { matched: { count: 0 }, others: [{ amount: 88_000 }] },
    })
    updateFixedAsset(db, id, computer(db))
    expect(state(db).outside.matched.count).toBe(1)
    deleteEntry(db, entry)
    expect(state(db)).toMatchObject({
      count: 1,
      amount: 88_000,
      bookedAmount: null,
      outside: { matched: { count: 0 }, others: [] },
    })
  })

  it('締めた年度は、結び付けたまま動かさない', () => {
    const db = book(2025, 2026)
    const id = createFixedAsset(db, computer(db))
    outside(db, 2025, ['借', '減価償却費', 88_000], ['貸', '減価償却累計額', 88_000])
    state(db)
    closeYear(db, 2025)
    db.update(fixedAssets).set({ businessUseRatio: 50 }).where(eq(fixedAssets.id, id)).run()
    expect(state(db)).toMatchObject({
      outside: { matched: { count: 1, amount: 88_000 }, others: [] },
    })
    expect(state(db, 2026)).toMatchObject({ count: 1, amount: 44_000 })
    expect(assetRegister(db, yearId(db, 2025)).assets[0].lock).toBe('closed')
  })

  it('確認待ちの仕訳は数えない', () => {
    const db = book(2025)
    createFixedAsset(db, computer(db))
    const id = outside(db, 2025, ['借', '減価償却費', 88_000], ['貸', '減価償却累計額', 88_000])
    db.update(journalEntries).set({ status: 'draft' }).where(eq(journalEntries.id, id)).run()
    expect(state(db)).toMatchObject({ count: 1, outside: { matched: { count: 0 }, others: [] } })
    expect(db.select().from(depreciationEntries).all()).toEqual([])
  })
})
