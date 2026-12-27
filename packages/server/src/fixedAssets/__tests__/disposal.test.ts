import { describe, expect, it } from 'vitest'
import type { DisposalInput } from '@kanean/shared'
import {
  depreciationEntries,
  fixedAssets,
  journalEntries,
  journalLines,
} from '../../db/data/schema.js'
import { requireAccountIdByName } from '../../db/lookups.js'
import type { DataDb } from '../../db/router.js'
import { filingPrecheck } from '../../filing/service.js'
import { requireStandalone } from '../../journal/entries.js'
import { taxSalesSummary, trialBalance } from '../../reports/reports.js'
import { assetAccountChecks } from '../books.js'
import { disposeFixedAsset, previewDisposal, undoDisposal } from '../disposal.js'
import { postDepreciation } from '../posting.js'
import { createFixedAsset, listFixedAssets, setChosenAmount } from '../register.js'
import { asset, buy, closeYear, entriesBy, useBook, useDirectMethod, yearId } from './book.js'
import { updateTaxProfile } from '../../taxreturn/profile.js'

const book = useBook()
const sale = (db: DataDb, date: string, price: number): DisposalInput => ({
  kind: 'sale',
  date,
  price,
  accountId: requireAccountIdByName(db, '普通預金'),
})

describe('除却', () => {
  it('手放した月までの償却を入れてから、残りを除却損と事業主貸に分ける', () => {
    const db = book(2024)
    const id = createFixedAsset(
      db,
      asset(db, { acquisitionCost: 250_000, acquiredDate: '2024-06-01', businessUseRatio: 80 }),
    )
    disposeFixedAsset(db, id, { kind: 'retirement', date: '2024-09-01' })
    // 6〜9月の4か月: ceil(50,000×4/12)=16,667。残り233,333の家事分は floor(20%)=46,666。
    expect(entriesBy(db, 'retirement')).toEqual([
      {
        date: '2024-09-01',
        description: '減価償却（9月に除却） 備品',
        lines: ['借 減価償却費 13334', '借 事業主貸 3333', '貸 減価償却累計額 16667'],
      },
      {
        date: '2024-09-01',
        description: '固定資産の除却 備品',
        lines: [
          '借 減価償却累計額 16667',
          '借 固定資産除却損 186667',
          '借 事業主貸 46666',
          '貸 工具器具備品 250000',
        ],
      },
    ])
    expect(db.select().from(fixedAssets).all()).toMatchObject([
      { status: 'retired', retiredDate: '2024-09-01', salePrice: null },
    ])
    expect(trialBalance(db, yearId(db, 2024)).balanced).toBe(true)
  })

  it('先に入れてあった1年分の償却は、手放した月までの分に入れ替わる', () => {
    const db = book(2024)
    const id = createFixedAsset(db, asset(db))
    postDepreciation(db, yearId(db, 2024))
    disposeFixedAsset(db, id, { kind: 'retirement', date: '2024-06-30' })
    expect(entriesBy(db, 'depreciation')).toEqual([])
    expect(db.select().from(depreciationEntries).all()).toMatchObject([
      { depreciationAmount: 100_000 },
    ])
    expect(entriesBy(db, 'retirement')[1].lines).toContain('借 固定資産除却損 900000')
  })

  it('直接法は残っている帳簿価額だけを外す', () => {
    const db = book(2024)
    useDirectMethod(db)
    const id = createFixedAsset(db, asset(db))
    disposeFixedAsset(db, id, { kind: 'retirement', date: '2024-12-31' })
    expect(entriesBy(db, 'retirement')[1].lines).toEqual([
      '借 固定資産除却損 800000',
      '貸 工具器具備品 800000',
    ])
  })

  it('この帳簿より前からある資産も、前の年までの償却を引いた残りを損にする', () => {
    const db = book(2025)
    const id = createFixedAsset(
      db,
      asset(db, { acquisitionCost: 600_000, acquiredDate: '2021-01-01' }),
    )
    expect(previewDisposal(db, id, { kind: 'retirement', date: '2025-12-31' })).toMatchObject({
      bookValue: 1,
      current: { depreciationAmount: 119_999 },
    })
    disposeFixedAsset(db, id, { kind: 'retirement', date: '2025-12-31' })
    expect(entriesBy(db, 'retirement')[1].lines).toEqual([
      '借 減価償却累計額 599999',
      '借 固定資産除却損 1',
      '貸 工具器具備品 600000',
    ])
  })

  it('全額を償却し終えた少額特例は、直接法なら仕訳が要らず、間接法なら取得価額と累計額を外す', () => {
    const lines = (direct: boolean) => {
      const db = book(2024, 2025)
      if (direct) useDirectMethod(db)
      const id = createFixedAsset(
        db,
        asset(db, { acquisitionCost: 250_000, depreciationMethod: 'minor_special' }),
      )
      disposeFixedAsset(db, id, { kind: 'retirement', date: '2025-03-31' })
      return entriesBy(db, 'retirement').map((e) => e.lines)
    }
    expect(lines(true)).toEqual([])
    expect(lines(false)).toEqual([['借 減価償却累計額 250000', '貸 工具器具備品 250000']])
  })

  it('一括償却は記録だけ残し、償却の仕訳は変えない', () => {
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
    expect(entriesBy(db, 'retirement')).toEqual([])
    expect(entriesBy(db, 'depreciation')).toHaveLength(1)
    expect(listFixedAssets(db, 2024)[0]).toMatchObject({
      disposal: { kind: 'retirement' },
      bookValue: 120_000,
    })
  })
})

describe('売却', () => {
  it('帳簿価額は事業主貸、代金は事業主借。事業分の代金だけ第4種の課税売上にする', () => {
    const db = book(2024)
    updateTaxProfile(db, yearId(db, 2024), { taxMethod: 'simplified', taxBusinessCategory: 5 })
    const id = createFixedAsset(
      db,
      asset(db, { name: '車', account: '車両運搬具', businessUseRatio: 60 }),
    )
    const preview = previewDisposal(db, id, sale(db, '2024-06-30', 1_100_001))
    expect(preview).toMatchObject({
      bookValue: 900_000,
      gain: 200_001,
      taxable: { amount: 660_001, label: '課税売上 10% 第4種' },
      current: { months: 6, depreciationAmount: 100_000 },
    })
    expect(preview.entries[2].lines[1]).toEqual({
      side: 'credit',
      accountName: '事業主借',
      subAccountName: null,
      amount: 660_001,
      taxLabel: '課税売上 10% 第4種',
    })
    disposeFixedAsset(db, id, sale(db, '2024-06-30', 1_100_001))
    expect(entriesBy(db, 'sale').slice(1)).toEqual([
      {
        date: '2024-06-30',
        description: '固定資産の売却 車',
        lines: ['借 減価償却累計額 100000', '借 事業主貸 900000', '貸 車両運搬具 1000000'],
      },
      {
        date: '2024-06-30',
        description: '車 売却代金',
        lines: [
          '借 普通預金 1100001',
          '貸 事業主借 660001 SALE_10_C4(60000)',
          '貸 事業主借 440000',
        ],
      },
    ])
    expect(taxSalesSummary(db, yearId(db, 2024)).rows).toMatchObject([
      { code: 'SALE_10_C4', grossAmount: 660_001 },
    ])
    expect(listFixedAssets(db, 2024)[0].disposal).toEqual({
      kind: 'sale',
      date: '2024-06-30',
      price: 1_100_001,
      gain: 200_001,
    })
  })

  it('免税事業者には消費税の話をしない', () => {
    const db = book(2024)
    updateTaxProfile(db, yearId(db, 2024), { taxMethod: 'exempt' })
    const id = createFixedAsset(db, asset(db, { name: '店舗', account: '建物', usefulLife: 22 }))
    expect(previewDisposal(db, id, sale(db, '2024-06-30', 1_100_000))).toMatchObject({
      taxable: null,
    })
  })

  it('一括償却資産の代金は、事業の収入（雑収入）になる', () => {
    const db = book(2024)
    const id = createFixedAsset(
      db,
      asset(db, {
        account: '一括償却資産',
        acquisitionCost: 180_000,
        depreciationMethod: 'lump_sum',
      }),
    )
    disposeFixedAsset(db, id, sale(db, '2024-06-30', 110_000))
    expect(entriesBy(db, 'sale')).toEqual([
      {
        date: '2024-06-30',
        description: '備品 売却代金',
        lines: ['借 普通預金 110000', '貸 雑収入 110000 SALE_10_C4(10000)'],
      },
    ])
    expect(listFixedAssets(db, 2024)[0].disposal?.gain).toBeNull()
  })

  it('もうけが50万円を超えるときと、損が出たときだけ、申告前の点検で知らせる', () => {
    const issue = (price: number) => {
      const db = book(2024)
      const id = createFixedAsset(db, asset(db, { usefulLife: 10, acquiredDate: '2024-01-01' }))
      disposeFixedAsset(db, id, sale(db, '2024-12-31', price)) // 帳簿価額 900,000
      return (
        filingPrecheck(db, yearId(db, 2024)).issues.find((i) => i.code === 'asset_sale')?.message ??
        null
      )
    }
    expect(issue(1_400_000)).toBeNull()
    expect(issue(1_400_001)).toContain('もうけが500,001円')
    expect(issue(850_000)).toContain('50,000円の損')
  })
})

describe('取り消し', () => {
  it('入れた仕訳を消して、持っている資産に戻す', () => {
    const db = book(2024)
    const id = createFixedAsset(db, asset(db))
    disposeFixedAsset(db, id, sale(db, '2024-06-30', 500_000))
    undoDisposal(db, id)
    expect(
      [journalEntries, journalLines, depreciationEntries].map(
        (t) => db.select().from(t).all().length,
      ),
    ).toEqual([0, 0, 0])
    expect(listFixedAssets(db, 2024)[0]).toMatchObject({
      disposal: null,
      lock: null,
      bookValue: 800_000,
    })
    disposeFixedAsset(db, id, { kind: 'retirement', date: '2024-07-31' })
    expect(entriesBy(db, 'retirement')).toHaveLength(2)
  })

  it('手放した資産は、前の年の任意償却の額も変えられない（売ったときの残高が変わるため）', () => {
    const db = book(2023, 2024)
    const id = createFixedAsset(
      db,
      asset(db, {
        account: '開業費',
        acquiredDate: '2023-03-01',
        depreciationMethod: 'voluntary',
        usefulLife: null,
      }),
    )
    disposeFixedAsset(db, id, { kind: 'retirement', date: '2024-06-30' })
    expect(() => setChosenAmount(db, id, 2023, 200_000)).toThrow(
      '先に除却・売却を取り消してください',
    )
    undoDisposal(db, id)
    setChosenAmount(db, id, 2023, 200_000)
  })

  it('仕訳帳から消したり直したりはできない（台帳と食い違うため）', () => {
    const db = book(2024)
    const id = createFixedAsset(db, asset(db))
    disposeFixedAsset(db, id, { kind: 'retirement', date: '2024-06-30' })
    expect(() => requireStandalone(db, db.select().from(journalEntries).all()[0].id)).toThrow(
      '固定資産の画面で',
    )
  })

  it('締めた年度の処分は取り消せない', () => {
    const db = book(2024)
    const id = createFixedAsset(db, asset(db))
    disposeFixedAsset(db, id, { kind: 'retirement', date: '2024-06-30' })
    closeYear(db, 2024)
    expect(() => undoDisposal(db, id)).toThrow('2024年度は締めているので取り消せません')
  })
})

describe('処分の入力の確かめ', () => {
  it('おかしい日付・代金・資産は断る', () => {
    const db = book(2024)
    const id = createFixedAsset(db, asset(db, { acquiredDate: '2024-02-01' }))
    const refuse = (input: DisposalInput, message: string) =>
      expect(() => disposeFixedAsset(db, id, input)).toThrow(message)
    refuse({ kind: 'retirement', date: '2024-01-31' }, '取得日より前')
    refuse({ kind: 'retirement', date: '2025-01-31' }, '除却した日')
    refuse({ kind: 'retirement', date: '2024-02-30' }, '存在しない日付')
    refuse({ kind: 'sale', date: '2024-06-30' }, '売った代金を入れて')
    refuse({ kind: 'sale', date: '2024-06-30', price: 1000 }, '代金を受け取った先')
    disposeFixedAsset(db, id, { kind: 'retirement', date: '2024-06-30' })
    refuse({ kind: 'retirement', date: '2024-07-31' }, '既に除却した資産です')
  })

  it('帳簿と台帳の残高は、処分のあとも合っている', () => {
    const db = book(2024)
    buy(db, '2024-01-01', '工具器具備品', 1_000_000)
    const id = createFixedAsset(db, asset(db))
    disposeFixedAsset(db, id, sale(db, '2024-06-30', 500_000))
    expect(assetAccountChecks(db, yearId(db, 2024))).toEqual([])
  })
})
