import { eq, sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { depreciationEntries, fixedAssets, journalEntries } from '../../db/data/schema.js'
import { deleteEntry } from '../../journal/entries.js'
import { profitAndLoss, trialBalance } from '../../reports/reports.js'
import { disposeFixedAsset } from '../disposal.js'
import { depreciationState, postDepreciation } from '../posting.js'
import { createFixedAsset } from '../register.js'
import {
  addYear,
  asset,
  closeYear,
  entriesBy,
  mazda,
  useBook,
  useDirectMethod,
  yearId,
} from './book.js'

const book = useBook()

describe('減価償却の仕訳', () => {
  it('ゴールデン: 間接法で、マツダ2 の最終年（経費219,960・家事219,959）', () => {
    const db = book(2023)
    const fy = yearId(db, 2023)
    createFixedAsset(db, mazda(db))
    expect(postDepreciation(db, fy)).toMatchObject({
      recordMethod: 'indirect',
      posted: 1,
      totalDepreciation: 439_919,
      totalBusinessAmount: 219_960,
      skipped: [],
    })
    expect(entriesBy(db, 'depreciation')).toEqual([
      {
        date: '2023-12-31',
        description: '減価償却 マツダ2',
        lines: ['借 減価償却費 219960', '借 事業主貸 219959', '貸 減価償却累計額 439919'],
      },
    ])
    expect(db.select().from(depreciationEntries).all()).toMatchObject([
      {
        openingBookValue: 439_920,
        depreciationAmount: 439_919,
        businessAmount: 219_960,
        closingBookValue: 1,
        businessUseRatio: 50,
      },
    ])
    expect(trialBalance(db, fy).balanced).toBe(true)
    expect(
      profitAndLoss(db, fy).expenses.rows.find((r) => r.accountName === '減価償却費')?.balance,
    ).toBe(219_960)
  })

  it('直接法は資産の科目から引く', () => {
    const db = book(2024)
    useDirectMethod(db)
    createFixedAsset(db, asset(db))
    expect(postDepreciation(db, yearId(db, 2024)).recordMethod).toBe('direct')
    expect(entriesBy(db, 'depreciation')[0].lines).toEqual([
      '借 減価償却費 200000',
      '貸 工具器具備品 200000',
    ])
  })

  it('間接法でも、ソフトウェアと一括償却資産は科目から直接引く', () => {
    const db = book(2024)
    createFixedAsset(
      db,
      asset(db, { name: 'ソフト', account: 'ソフトウェア', acquisitionCost: 600_000 }),
    )
    createFixedAsset(
      db,
      asset(db, {
        name: '椅子',
        account: '一括償却資産',
        acquisitionCost: 180_000,
        depreciationMethod: 'lump_sum',
      }),
    )
    postDepreciation(db, yearId(db, 2024))
    expect(entriesBy(db, 'depreciation').map((e) => e.lines[1])).toEqual([
      '貸 ソフトウェア 120000',
      '貸 一括償却資産 60000',
    ])
  })

  it('前の版が一括償却を累計額に溜めていたら、次の仕訳で資産の科目へ振り替える', () => {
    const db = book(2024, 2025)
    const id = createFixedAsset(
      db,
      asset(db, {
        name: '椅子',
        account: '一括償却資産',
        acquisitionCost: 180_000,
        depreciationMethod: 'lump_sum',
      }),
    )
    db.update(fixedAssets).set({ accountId: null }).run()
    postDepreciation(db, yearId(db, 2024))
    expect(entriesBy(db, 'depreciation')[0].lines[1]).toBe('貸 減価償却累計額 60000')
    db.update(fixedAssets)
      .set({ accountId: asset(db, { account: '一括償却資産' }).accountId })
      .where(eq(fixedAssets.id, id))
      .run()
    closeYear(db, 2024)
    postDepreciation(db, yearId(db, 2025))
    expect(entriesBy(db, 'depreciation')[1].lines).toEqual([
      '借 減価償却費 60000',
      '貸 一括償却資産 60000',
      '借 減価償却累計額 60000',
      '貸 一括償却資産 60000',
    ])
    expect(depreciationState(db, yearId(db, 2025)).upToDate).toBe(true)
  })

  it('入れ直しても重複せず、途中で失敗したら前の仕訳が残る', () => {
    const db = book(2024)
    const fy = yearId(db, 2024)
    createFixedAsset(db, asset(db, { name: 'A' }))
    createFixedAsset(db, asset(db, { name: 'B' }))
    postDepreciation(db, fy)
    postDepreciation(db, fy)
    const count = () =>
      [journalEntries, depreciationEntries].map((t) => db.select().from(t).all().length)
    expect(count()).toEqual([2, 2])
    db.run(
      sql`CREATE TRIGGER fail_mid AFTER INSERT ON journal_entries WHEN NEW.description = '減価償却 B' BEGIN SELECT RAISE(ABORT, 'simulated'); END`,
    )
    expect(() => postDepreciation(db, fy)).toThrow()
    expect(count()).toEqual([2, 2])
  })

  it('仕訳を手で消してから入れ直しても、償却の記録は1年に1つ', () => {
    const db = book(2024)
    createFixedAsset(db, asset(db))
    postDepreciation(db, yearId(db, 2024))
    deleteEntry(db, db.select().from(journalEntries).all()[0].id)
    expect(db.select().from(depreciationEntries).all()).toMatchObject([{ journalEntryId: null }])
    postDepreciation(db, yearId(db, 2024))
    expect(db.select().from(depreciationEntries).all()).toHaveLength(1)
  })

  it('手放した年の償却は処分と一緒に入っているので、入れ直しても重ならない', () => {
    const db = book(2024)
    const id = createFixedAsset(db, asset(db))
    disposeFixedAsset(db, id, { kind: 'retirement', date: '2024-09-30' })
    expect(postDepreciation(db, yearId(db, 2024)).posted).toBe(0)
    expect(db.select().from(depreciationEntries).all()).toMatchObject([
      { depreciationAmount: 150_000 },
    ])
  })

  it('翌年に手放した資産も、前の年度の償却は入れられる', () => {
    const db = book(2024, 2025)
    const id = createFixedAsset(db, asset(db))
    disposeFixedAsset(db, id, { kind: 'retirement', date: '2025-01-31' })
    expect(postDepreciation(db, yearId(db, 2024))).toMatchObject({
      posted: 1,
      totalDepreciation: 200_000,
    })
  })

  it('一括償却は手放しても3年続き、4年目は無い', () => {
    const db = book(2024)
    const id = createFixedAsset(
      db,
      asset(db, {
        account: '一括償却資産',
        acquisitionCost: 180_000,
        depreciationMethod: 'lump_sum',
      }),
    )
    postDepreciation(db, yearId(db, 2024))
    disposeFixedAsset(db, id, { kind: 'retirement', date: '2024-06-30' })
    expect(
      [2025, 2026, 2027].map((y) => postDepreciation(db, addYear(db, y)).totalDepreciation),
    ).toEqual([60_000, 60_000, 0])
    expect(
      db
        .select()
        .from(depreciationEntries)
        .all()
        .map((d) => d.closingBookValue),
    ).toEqual([120_000, 60_000, 0])
  })

  it('同じ年に使い始めた一括償却資産は、合計を3で割った額（切上げ）に合わせて償却する', () => {
    const db = book(2024)
    const lump = (name: string, acquisitionCost: number) =>
      createFixedAsset(
        db,
        asset(db, {
          name,
          account: '一括償却資産',
          acquisitionCost,
          depreciationMethod: 'lump_sum',
        }),
      )
    lump('椅子', 100_000)
    lump('棚', 130_000)
    // (100,000 + 130,000) ÷ 3 = 76,666.6… → 76,667。3年目は残りの 76,666。
    expect(
      [
        postDepreciation(db, yearId(db, 2024)),
        ...[2025, 2026].map((y) => postDepreciation(db, addYear(db, y))),
      ].map((r) => r.totalDepreciation),
    ).toEqual([76_667, 76_667, 76_666])
    expect(
      db
        .select()
        .from(depreciationEntries)
        .all()
        .map((d) => d.closingBookValue),
    ).toEqual([66_666, 86_667, 33_332, 43_334, 0, 0])
  })

  it('前から超えている少額特例は、枠に入る分だけ入れて、残りを知らせる', () => {
    const db = book(2024)
    const input = asset(db, {
      acquisitionCost: 250_000,
      acquiredDate: '2024-04-01',
      depreciationMethod: 'minor_special',
    })
    const ids = Array.from({ length: 12 }, () => createFixedAsset(db, input))
    db.insert(fixedAssets)
      .values({ ...input, name: '13件目', createdAt: 'x', updatedAt: 'x' })
      .run()
    expect(postDepreciation(db, yearId(db, 2024))).toMatchObject({
      posted: ids.length,
      totalDepreciation: 3_000_000,
      skipped: [{ name: '13件目' }],
    })
  })
})

describe('仕訳が台帳どおりか', () => {
  it('入れる前・台帳を直したあとは、最新ではない', () => {
    const db = book(2024)
    const fy = yearId(db, 2024)
    expect(depreciationState(db, fy)).toEqual({
      count: 0,
      amount: 0,
      bookedAmount: null,
      upToDate: true,
      skipped: [],
      outside: { matched: { count: 0, amount: 0 }, others: [] },
    })
    createFixedAsset(db, asset(db))
    expect(depreciationState(db, fy)).toMatchObject({
      count: 1,
      amount: 200_000,
      bookedAmount: null,
      upToDate: false,
    })
    postDepreciation(db, fy)
    expect(depreciationState(db, fy)).toMatchObject({ bookedAmount: 200_000, upToDate: true })
    db.update(fixedAssets).set({ businessUseRatio: 80 }).run()
    expect(depreciationState(db, fy)).toMatchObject({
      amount: 160_000,
      bookedAmount: 200_000,
      upToDate: false,
    })
  })

  it('締めた年度は、あとで台帳が変わっても入っている仕訳が正', () => {
    const db = book(2024)
    createFixedAsset(db, asset(db))
    postDepreciation(db, yearId(db, 2024))
    closeYear(db, 2024)
    useDirectMethod(db)
    db.update(fixedAssets).set({ businessUseRatio: 80 }).run()
    expect(depreciationState(db, yearId(db, 2024))).toMatchObject({
      amount: 200_000,
      bookedAmount: 200_000,
      upToDate: true,
    })
  })
})
