import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import type { AssetPreview, FixedAssetInput } from '@kanean/shared'
import { depreciationEntries, fixedAssets, journalEntries } from '../../db/data/schema.js'
import type { DataDb } from '../../db/router.js'
import { getEntry } from '../../journal/entries.js'
import { assetRegister } from '../books.js'
import { disposeFixedAsset } from '../disposal.js'
import { postDepreciation } from '../posting.js'
import {
  createFixedAsset,
  deleteFixedAsset,
  fixedAssetSchedule,
  linkPurchase,
  listFixedAssets,
  previewAsset,
  setChosenAmount,
  updateFixedAsset,
} from '../register.js'
import { addYear, asset, buy, closeYear, entriesBy, mazda, useBook, yearId } from './book.js'
import { updateBusinessSettings } from '../../masters/businessSettings.js'
import { requireAccountIdByName } from '../../db/lookups.js'
import { updateTaxProfile } from '../../taxreturn/profile.js'

const book = useBook()
const only = (db: DataDb, year: number) => listFixedAssets(db, year)[0]
const preview = (...args: Parameters<typeof previewAsset>): AssetPreview => {
  const result = previewAsset(...args)
  if ('problem' in result) throw new Error(result.problem)
  return result
}

describe('台帳の見え方', () => {
  it('ゴールデン: マツダ2 の最終年と、全期間', () => {
    const db = book(2023)
    const id = createFixedAsset(db, mazda(db))
    expect(only(db, 2023)).toMatchObject({
      accountName: '車両運搬具',
      openingBookValue: 439_920,
      bookValue: 1,
      current: {
        depreciationAmount: 439_919,
        businessAmount: 219_960,
        householdAmount: 219_959,
        booked: false,
      },
    })
    expect(
      fixedAssetSchedule(db, id, 2023).years.map((y) => [
        y.year,
        y.depreciationAmount,
        y.closingBookValue,
      ]),
    ).toEqual([
      [2021, 314_230, 1_194_070],
      [2022, 754_150, 439_920],
      [2023, 439_919, 1],
    ])
  })

  it('償却が終わったあとは備忘価額のまま。取得する前の年度には出さない', () => {
    const db = book(2023)
    createFixedAsset(db, mazda(db))
    expect(only(db, 2024)).toMatchObject({ current: null, openingBookValue: 1, bookValue: 1 })
    expect(listFixedAssets(db, 2020)).toEqual([])
  })

  it('管理番号の順に並べ、番号の無い資産はそのあとに登録順', () => {
    const db = book(2024)
    for (const [name, managementNo] of [
      ['番号なし1'],
      ['10番', 'A-10'],
      ['2番', 'A-2'],
      ['番号なし2'],
    ])
      createFixedAsset(db, asset(db, { name, managementNo }))
    expect(listFixedAssets(db, 2024).map((a) => a.name)).toEqual([
      '2番',
      '10番',
      '番号なし1',
      '番号なし2',
    ])
  })

  it('買ったけれど使い始めていない年は、取得価額のまま', () => {
    const db = book(2024)
    createFixedAsset(db, asset(db, { acquiredDate: '2024-11-01', businessStartDate: '2025-02-01' }))
    expect(only(db, 2024)).toMatchObject({ current: null, bookValue: 1_000_000 })
    expect(only(db, 2025).current).toMatchObject({ months: 11 })
  })

  it('計算できない登録（科目も耐用年数も無い前の版のもの）も、一覧に出して直せる', () => {
    const db = book(2024)
    const { id } = db
      .insert(fixedAssets)
      .values({
        name: '古い登録',
        acquisitionCost: 300_000,
        acquiredDate: '2024-01-01',
        depreciationMethod: 'old_declining_balance',
        createdAt: 'x',
        updatedAt: 'x',
      })
      .returning()
      .all()[0]
    expect(only(db, 2024)).toMatchObject({
      supported: false,
      accountName: null,
      current: null,
      bookValue: 300_000,
    })
    updateFixedAsset(db, id, asset(db, { name: '古い登録', acquisitionCost: 300_000 }))
    expect(only(db, 2024)).toMatchObject({
      supported: true,
      current: { depreciationAmount: 60_000 },
    })
  })
})

describe('締めた年度の償却', () => {
  it('まだ償却していなくても、締めた年度に買った仕訳があれば、額・日付・科目は変えられない', () => {
    const db = book(2024)
    const kaigyohi = (over: Partial<FixedAssetInput> = {}) =>
      asset(db, {
        name: '開業費',
        account: '開業費',
        acquisitionCost: 800_000,
        acquiredDate: '2024-04-01',
        depreciationMethod: 'voluntary',
        usefulLife: null,
        ...over,
      })
    const id = createFixedAsset(db, kaigyohi(), { bookIntake: true })
    closeYear(db, 2024)
    addYear(db, 2025)
    expect(only(db, 2025)).toMatchObject({ lock: null, closedPurchaseYear: 2024 })
    expect(() => updateFixedAsset(db, id, kaigyohi({ acquisitionCost: 300_000 }))).toThrow(
      '買った仕訳が締めた2024年度にあるので、取得価額は変えられません',
    )
    updateFixedAsset(db, id, kaigyohi({ name: '開業費（準備）' }))
    setChosenAmount(db, id, 2025, 200_000)
    expect(only(db, 2025)).toMatchObject({
      name: '開業費（準備）',
      current: { depreciationAmount: 200_000 },
    })
  })

  it('帳簿に入れた額のまま残し、続きはその残高から計算する', () => {
    const db = book(2024, 2025)
    const id = createFixedAsset(db, asset(db))
    postDepreciation(db, yearId(db, 2024))
    db.update(depreciationEntries)
      .set({ depreciationAmount: 199_990, businessAmount: 199_990, closingBookValue: 800_010 })
      .run()
    closeYear(db, 2024)
    // 事業割合は途中で変えられて、締めた年度の額には効かない。
    updateFixedAsset(db, id, asset(db, { businessUseRatio: 50 }))
    const { years } = fixedAssetSchedule(db, id, 2025)
    expect(years[0]).toMatchObject({
      year: 2024,
      depreciationAmount: 199_990,
      businessAmount: 199_990,
      businessUseRatio: 100,
      booked: true,
    })
    expect(years[1]).toMatchObject({
      year: 2025,
      openingBookValue: 800_010,
      depreciationAmount: 200_000,
      businessAmount: 100_000,
      businessUseRatio: 50,
      booked: false,
    })
    expect(years.slice(-2)).toMatchObject([
      { year: 2028, closingBookValue: 10 },
      { year: 2029, depreciationAmount: 9, closingBookValue: 1 },
    ])
  })

  it('償却の額を決める項目は変えられない。名前やメモ、まだ無い科目は入れられる', () => {
    const db = book(2024)
    const id = createFixedAsset(db, asset(db))
    db.update(fixedAssets).set({ accountId: null }).run()
    postDepreciation(db, yearId(db, 2024))
    closeYear(db, 2024)
    expect(() =>
      updateFixedAsset(db, id, asset(db, { usefulLife: 6, acquisitionCost: 900_000 })),
    ).toThrow('締めた年度で償却しているので、取得価額・耐用年数は変えられません')
    updateFixedAsset(db, id, asset(db, { name: '作業台', note: '2階' }))
    expect(only(db, 2024)).toMatchObject({
      name: '作業台',
      note: '2階',
      accountName: '工具器具備品',
      lock: 'closed',
    })
    expect(() => updateFixedAsset(db, id, asset(db, { account: '機械装置' }))).toThrow(
      '勘定科目は変えられません',
    )
    expect(() => deleteFixedAsset(db, id)).toThrow('締めた年度で償却しているので消せません')
  })

  it('締める前なら、入れた償却の仕訳ごと消せる', () => {
    const db = book(2024)
    const id = createFixedAsset(db, asset(db))
    postDepreciation(db, yearId(db, 2024))
    deleteFixedAsset(db, id)
    expect(
      [fixedAssets, depreciationEntries, journalEntries].map(
        (t) => db.select().from(t).all().length,
      ),
    ).toEqual([0, 0, 0])
  })

  it('台帳に入れたときに作った事業主借の仕訳は、一緒に消える。買った仕訳は残る', () => {
    const db = book(2024)
    const own = createFixedAsset(
      db,
      asset(db, {
        name: '開業費',
        account: '開業費',
        acquisitionCost: 183_000,
        depreciationMethod: 'voluntary',
        usefulLife: null,
      }),
      { bookIntake: true },
    )
    const bought = createFixedAsset(db, asset(db, { acquisitionCost: 198_000 }), {
      purchase: { entryId: buy(db, '2024-01-01', '工具器具備品', 198_000), lineNo: 1 },
    })
    expect(listFixedAssets(db, 2024).map((a) => a.intake)).toEqual([true, false])
    deleteFixedAsset(db, own)
    deleteFixedAsset(db, bought)
    expect(
      db
        .select()
        .from(journalEntries)
        .all()
        .map((e) => e.sourceRef),
    ).toEqual([null])
  })
})

describe('途中から始める資産', () => {
  it('前の帳簿から引き継いだ未償却残高から計算する', () => {
    const db = book(2025)
    createFixedAsset(
      db,
      asset(db, {
        acquisitionCost: 600_000,
        acquiredDate: '2023-07-01',
        opening: { year: 2025, bookValue: 419_990 as never },
      }),
    )
    expect(only(db, 2025)).toMatchObject({
      privateUse: false,
      opening: { year: 2025, bookValue: 419_990 },
      openingBookValue: 419_990,
      current: { depreciationAmount: 120_000, closingBookValue: 299_990 },
    })
  })

  it('未償却残高は、使い始めた年の翌年より後のもの・取得価額までだけ', () => {
    const db = book(2025)
    const add = (year: number, bookValue: number) =>
      createFixedAsset(
        db,
        asset(db, { acquiredDate: '2024-07-01', opening: { year, bookValue: bookValue as never } }),
      )
    expect(() => add(2024, 500_000)).toThrow('使い始めた年の翌年より後')
    expect(() => add(2025, 1_000_001)).toThrow('0円から取得価額まで')
  })

  it('ゴールデン: 家で使っていた物は、減った分を引いた残りから始める（国税庁 No.2109）', () => {
    const db = book(2023)
    const input = asset(db, {
      name: '自宅',
      account: '建物',
      acquisitionCost: 10_000_000,
      acquiredDate: '2010-06-10',
      businessStartDate: '2023-04-01',
      usefulLife: 22,
      privateUse: true,
    })
    const { converted, years } = preview(db, input, 2023)
    expect(converted).toEqual({ years: 13, bookValue: 6_373_000 })
    expect(years[0]).toMatchObject({
      year: 2023,
      months: 9,
      depreciationAmount: 345_000,
      closingBookValue: 6_028_000,
    })
    createFixedAsset(db, input, { bookIntake: true })
    expect(only(db, 2023)).toMatchObject({
      privateUse: true,
      opening: null,
      openingBookValue: 6_373_000,
      bookValue: 6_028_000,
    })
    expect(entriesBy(db, 'manual')).toEqual([
      {
        date: '2023-04-01',
        description: '家で使っていた物を事業用に 自宅',
        lines: ['借 建物 6373000', '貸 事業主借 6373000'],
      },
    ])
    expect(assetRegister(db, yearId(db, 2023)).candidates).toEqual([])
  })

  it('個人のお金で買った物は、買った額で受け入れる仕訳も入れられる', () => {
    const db = book(2024)
    createFixedAsset(
      db,
      asset(db, {
        name: '開業費',
        account: '開業費',
        acquisitionCost: 183_000,
        acquiredDate: '2024-04-01',
        depreciationMethod: 'voluntary',
        usefulLife: null,
      }),
      { bookIntake: true },
    )
    expect(entriesBy(db, 'manual')).toMatchObject([
      {
        date: '2024-04-01',
        description: '開業費（個人のお金で払った分）',
        lines: [expect.stringContaining('借 開業費 183000'), '貸 事業主借 183000'],
      },
    ])
    const { candidates, checks } = assetRegister(db, yearId(db, 2024))
    expect(candidates).toEqual([])
    expect(checks.map((c) => [c.accountName, c.books, c.register])).toEqual([
      ['開業費', 183_000, 183_000],
    ])
  })

  it('中古は、簡便法で見積もった耐用年数を使う', () => {
    const db = book(2021)
    createFixedAsset(
      db,
      asset(db, {
        account: '車両運搬具',
        acquisitionCost: 1_508_300,
        acquiredDate: '2021-08-10',
        firstUsedMonth: '2017-10',
        legalLife: 6,
        usefulLife: 6,
      }),
    )
    expect(only(db, 2021)).toMatchObject({
      firstUsedMonth: '2017-10',
      legalLife: 6,
      usefulLife: 2,
      current: { depreciationAmount: 314_230 },
    })
  })
})

describe('償却のしかたの試算', () => {
  const summary = (db: DataDb, over: Parameters<typeof asset>[1], year = 2026) =>
    preview(db, asset(db, { acquiredDate: '2026-02-14', ...over }), year).methods.map((m) => [
      m.method,
      m.expense,
      m.lastYear,
      m.refused === null,
    ])

  it('選べるしかたごとに、今年の経費と終わる年を出す', () => {
    const db = book(2026)
    expect(summary(db, { acquisitionCost: 180_000, usefulLife: 4 })).toEqual([
      ['minor_special', 180_000, 2026, true],
      ['lump_sum', 60_000, 2028, true],
      ['straight_line', 41_250, 2030, true],
      ['declining_balance', 82_500, 2029, true],
    ])
    expect(
      summary(db, { acquisitionCost: 350_000, usefulLife: 4 }).map(([, , , ok]) => ok),
    ).toEqual([false, false, true, true])
  })

  it('しかたを選ぶ前は、早く経費になるもので試算する。この帳簿より前からある物は定額法', () => {
    const db = book(2026)
    const first = (over: Parameters<typeof asset>[1]) =>
      preview(
        db,
        { ...asset(db, { acquiredDate: '2026-02-14', ...over }), depreciationMethod: null },
        2026,
      ).method
    expect(first({ acquisitionCost: 180_000 })).toBe('minor_special')
    expect(first({ acquisitionCost: 500_000 })).toBe('straight_line')
    expect(first({ acquisitionCost: 180_000, acquiredDate: '2024-02-14' })).toBe('straight_line')
    expect(first({ account: '開業費', acquisitionCost: 80_000, usefulLife: null })).toBe(
      'voluntary',
    )
    // 選んだあとで値段が上がり、使えなくなった
    expect(
      preview(
        db,
        asset(db, {
          acquiredDate: '2026-02-14',
          acquisitionCost: 500_000,
          depreciationMethod: 'minor_special',
        }),
        2026,
      ).method,
    ).toBe('straight_line')
  })

  it('白色申告では、少額特例を使えない', () => {
    const db = book(2026)
    updateTaxProfile(db, yearId(db, 2026), { filingType: 'white' })
    const input = asset(db, { acquisitionCost: 180_000, acquiredDate: '2026-02-14' })
    expect(preview(db, { ...input, depreciationMethod: null }, 2026)).toMatchObject({
      method: 'lump_sum',
      methods: [
        { method: 'minor_special', refused: '少額特例は、青色申告の人だけが使えます' },
        {},
        {},
        {},
      ],
    })
    expect(assetRegister(db, yearId(db, 2026)).minorSpecial).toBeNull()
  })

  it('耐用年数が決まる前でも、年数を使わないしかたは計算する', () => {
    const db = book(2026)
    expect(
      summary(db, { acquisitionCost: 180_000, usefulLife: null }).map(([, expense]) => expense),
    ).toEqual([180_000, 60_000, null, null])
  })

  it('入力が足りなくて計算できないときは、足りないものを返す', () => {
    const db = book(2026)
    const problem = (over: Parameters<typeof asset>[1]) =>
      previewAsset(db, asset(db, { acquiredDate: '2026-02-14', ...over }), 2026)
    expect(problem({ acquiredDate: '' })).toEqual({ problem: '取得日を入れてください' })
    expect(problem({ usefulLife: null, privateUse: true })).toEqual({
      problem: '耐用年数を入れてください',
    })
    expect(problem({ usefulLife: null, firstUsedMonth: '2021-04' })).toEqual({
      problem: '新品としての耐用年数を入れてください',
    })
  })

  it('少額特例の1年の枠は、直している資産を除いて数える', () => {
    const db = book(2026)
    const input = asset(db, {
      acquisitionCost: 290_000,
      acquiredDate: '2026-02-01',
      depreciationMethod: 'minor_special',
    })
    const id = Array.from({ length: 10 }, () => createFixedAsset(db, input)).at(-1)
    expect(() => createFixedAsset(db, input)).toThrow(
      '少額特例は1年に300万円までです（残り100,000円）',
    )
    expect(preview(db, input, 2026).methods[0].refused).toContain('残り100,000円')
    expect(preview(db, input, 2026, id).methods[0].refused).toBeNull()
    expect(assetRegister(db, yearId(db, 2026)).minorSpecial).toEqual({
      used: 2_900_000,
      cap: 3_000_000,
    })
  })
})

describe('開業した年の少額特例', () => {
  it('300万円の枠を、開業した月からの月数で割る。超える分は、ふつうの償却になる', () => {
    const db = book(2026)
    updateBusinessSettings(db, { openedOn: '2026-10-05' })
    const add = (acquisitionCost: number, acquiredDate: string, usefulLife: number) =>
      createFixedAsset(
        db,
        asset(db, {
          acquisitionCost,
          acquiredDate,
          usefulLife,
          depreciationMethod: preview(
            db,
            {
              ...asset(db, { acquisitionCost, acquiredDate, usefulLife }),
              depreciationMethod: null,
            },
            2026,
          ).method,
        }),
      )
    add(380_000, '2026-10-10', 4)
    add(370_000, '2026-10-20', 4)
    expect(assetRegister(db, yearId(db, 2026)).minorSpecial).toEqual({
      used: 750_000,
      cap: 750_000,
    })
    add(390_000, '2026-10-25', 5)
    add(395_000, '2026-11-01', 4)
    expect(
      listFixedAssets(db, 2026).map((a) => [a.depreciationMethod, a.current?.depreciationAmount]),
    ).toEqual([
      ['minor_special', 380_000],
      ['minor_special', 370_000],
      ['straight_line', 19_500],
      ['straight_line', 16_459],
    ])
    expect(
      preview(db, asset(db, { acquisitionCost: 100_000, acquiredDate: '2026-12-01' }), 2026)
        .methods[0].refused,
    ).toBe('開業した年の少額特例は、月割りで75万円までです（残り0円）')
  })
})

describe('ソフトウェア（無形固定資産）', () => {
  it('備忘価額を残さず、0円まで償却する', () => {
    const db = book(2026)
    const id = createFixedAsset(
      db,
      asset(db, {
        name: '販売管理ソフト',
        account: 'ソフトウェア',
        acquisitionCost: 1_000_000,
        acquiredDate: '2026-04-01',
        usefulLife: 5,
      }),
    )
    expect(
      fixedAssetSchedule(db, id, 2026).years.map((y) => [
        y.year,
        y.depreciationAmount,
        y.closingBookValue,
      ]),
    ).toEqual([
      [2026, 150_000, 850_000],
      [2027, 200_000, 650_000],
      [2028, 200_000, 450_000],
      [2029, 200_000, 250_000],
      [2030, 200_000, 50_000],
      [2031, 50_000, 0],
    ])
  })
})

describe('礼金・権利金（均等償却）', () => {
  const keyMoney = (db: DataDb, acquisitionCost = 300_000) =>
    asset(db, {
      name: '事務所の礼金',
      account: '長期前払費用',
      acquisitionCost,
      acquiredDate: '2026-04-10',
      depreciationMethod: 'equal',
    })

  it('払った月から、決めた年数の月割りで 0円まで経費にする。償却は科目から直接引く', () => {
    const db = book(2026)
    expect(preview(db, { ...keyMoney(db), depreciationMethod: null }, 2026)).toMatchObject({
      method: 'equal',
      methods: [{ method: 'equal', refused: null, expense: 45_000, lastYear: 2031 }],
    })
    const id = createFixedAsset(db, keyMoney(db))
    expect(
      fixedAssetSchedule(db, id, 2026).years.map((y) => [
        y.year,
        y.months,
        y.depreciationAmount,
        y.closingBookValue,
      ]),
    ).toEqual([
      [2026, 9, 45_000, 255_000],
      [2027, 12, 60_000, 195_000],
      [2028, 12, 60_000, 135_000],
      [2029, 12, 60_000, 75_000],
      [2030, 12, 60_000, 15_000],
      [2031, 3, 15_000, 0],
    ])
    postDepreciation(db, yearId(db, 2026))
    expect(entriesBy(db, 'depreciation')[0].lines).toEqual([
      '借 減価償却費 45000',
      '貸 長期前払費用 45000',
    ])
  })

  it('20万円に満たなければ台帳に入れず、その年の経費にする', () => {
    const db = book(2026)
    expect(preview(db, keyMoney(db, 199_999), 2026).methods).toMatchObject([
      { method: 'equal', refused: expect.stringContaining('20万円') },
    ])
  })

  it('借りるのをやめたら、その月まで償却して、残りを経費にする。売ることはできない', () => {
    const db = book(2026)
    const id = createFixedAsset(db, keyMoney(db))
    disposeFixedAsset(db, id, { kind: 'retirement', date: '2026-09-30' })
    expect(entriesBy(db, 'retirement').map((e) => e.lines)).toEqual([
      ['借 減価償却費 30000', '貸 長期前払費用 30000'],
      ['借 固定資産除却損 270000', '貸 長期前払費用 270000'],
    ])
    const other = createFixedAsset(db, keyMoney(db))
    expect(() =>
      disposeFixedAsset(db, other, {
        kind: 'sale',
        date: '2026-09-30',
        price: 1,
        accountId: requireAccountIdByName(db, '普通預金'),
      }),
    ).toThrow()
  })
})

describe('開業費（任意償却）', () => {
  it('年ごとに決めた額を、減価償却費にする', () => {
    const db = book(2024, 2025)
    const id = createFixedAsset(
      db,
      asset(db, {
        name: '開業費',
        account: '開業費',
        acquisitionCost: 80_000,
        depreciationMethod: 'voluntary',
        usefulLife: null,
      }),
    )
    expect(only(db, 2024)).toMatchObject({ supported: true, current: null, bookValue: 80_000 })
    setChosenAmount(db, id, 2024, 30_000)
    postDepreciation(db, yearId(db, 2024))
    expect(entriesBy(db, 'depreciation')[0].lines).toEqual([
      '借 減価償却費 30000',
      '貸 開業費 30000',
    ])
    expect(() => setChosenAmount(db, id, 2025, 50_001)).toThrow('残りの50,000円まで')
    setChosenAmount(db, id, 2025, 50_000)
    expect(only(db, 2025)).toMatchObject({
      openingBookValue: 50_000,
      bookValue: 0,
      current: { depreciationAmount: 50_000 },
    })
    setChosenAmount(db, id, 2025, 0)
    expect(only(db, 2025).current).toBeNull()
  })
})

describe('購入の仕訳とのつながり', () => {
  it('経費に入れてあった購入から登録すると、科目が固定資産に直る', () => {
    const db = book(2024)
    const entryId = buy(db, '2024-03-10', '消耗品費', 250_000, 'モニター')
    const id = createFixedAsset(
      db,
      asset(db, { acquisitionCost: 250_000, acquiredDate: '2024-03-10' }),
      { purchase: { entryId, lineNo: 1 } },
    )
    expect(getEntry(db, entryId).lines.map((l) => [l.accountName, l.amount])).toEqual([
      ['工具器具備品', 250_000],
      ['普通預金', 250_000],
    ])
    expect(fixedAssetSchedule(db, id, 2024)).toMatchObject({
      asset: { purchaseEntryId: entryId },
      entries: [{ id: entryId, amount: 250_000 }],
    })
    postDepreciation(db, yearId(db, 2024))
    const linked = fixedAssetSchedule(db, id, 2024).entries.map((e) => getEntry(db, e.id).assets)
    expect(linked).toEqual([[{ id, name: '備品' }], [{ id, name: '備品' }]])
  })

  it('貸方の行や、無い仕訳には結び付けない（登録ごと取りやめる）', () => {
    const db = book(2024)
    const entryId = buy(db, '2024-03-10', '消耗品費', 250_000)
    expect(() => createFixedAsset(db, asset(db), { purchase: { entryId, lineNo: 2 } })).toThrow(
      '購入の仕訳が見つかりません',
    )
    expect(db.select().from(fixedAssets).all()).toEqual([])
    const id = createFixedAsset(db, asset(db))
    expect(() => linkPurchase(db, id, { entryId: 999, lineNo: 1 })).toThrow(
      '購入の仕訳が見つかりません',
    )
  })
})

describe('結び付けていない資産の、買った仕訳', () => {
  const entries = (db: DataDb, id: number) =>
    fixedAssetSchedule(db, id, 2024).entries.map((e) => e.id)
  it('同じ科目・同じ額の仕訳が1件だけなら、それを出す', () => {
    const db = book(2024)
    const id = createFixedAsset(db, asset(db, { acquisitionCost: 250_000 }))
    expect(entries(db, id)).toEqual([])
    buy(db, '2024-03-10', '消耗品費', 250_000)
    buy(db, '2024-03-10', '工具器具備品', 260_000)
    expect(entries(db, id)).toEqual([])
    const entryId = buy(db, '2024-04-10', '工具器具備品', 250_000)
    expect(entries(db, id)).toEqual([entryId])
  })

  it('2件あって決められないときと、ほかの資産の仕訳は出さない', () => {
    const db = book(2024)
    const id = createFixedAsset(db, asset(db, { acquisitionCost: 250_000 }))
    const first = buy(db, '2024-03-10', '工具器具備品', 250_000)
    const second = buy(db, '2024-04-10', '工具器具備品', 250_000)
    expect(entries(db, id)).toEqual([])
    createFixedAsset(db, asset(db, { acquisitionCost: 250_000 }), {
      purchase: { entryId: first, lineNo: 1 },
    })
    expect(entries(db, id)).toEqual([second])
  })
})

describe('入力の確かめ', () => {
  it('足りない・おかしい入力は断る', () => {
    const db = book(2024)
    const refuse = (over: Partial<FixedAssetInput> & { account?: string }, message: string) =>
      expect(() => createFixedAsset(db, asset(db, over)), JSON.stringify(over)).toThrow(message)
    refuse({ name: '  ' }, '名称を入れてください')
    refuse({ accountId: null }, '勘定科目を選んでください')
    refuse({ account: '土地' }, '固定資産の科目を選んでください')
    refuse({ acquisitionCost: 0 }, '取得価額を1円以上で')
    refuse({ acquisitionCost: 99_999 }, '10万円未満の物は固定資産にせず')
    refuse({ acquiredDate: '2024-02-30' }, '存在しない日付')
    refuse({ businessStartDate: '2023-12-31' }, '取得日より後')
    refuse({ businessUseRatio: 33.3 }, '0〜100の整数')
    refuse({ usefulLife: null }, '耐用年数を入れてください')
    refuse({ usefulLife: 51 }, '国税庁の表にありません')
    refuse({ depreciationRate: 1.5 }, '0より大きく1以下')
    refuse({ depreciationRate: 0.1234567 }, '国税庁の表にありません')
    refuse({ depreciationMethod: 'lump_sum' }, '一括償却は20万円未満')
    refuse(
      { depreciationMethod: 'minor_special', acquisitionCost: 300_000 },
      '少額特例は30万円未満',
    )
    refuse({ account: '建物', depreciationMethod: 'declining_balance' }, '定額法だけです')
    refuse({ depreciationMethod: 'nope' as never }, '償却のしかたを選んでください')
    refuse({ firstUsedMonth: '2020-13', legalLife: 6 }, '最初に使われた年月')
    refuse({ firstUsedMonth: '2020-04' }, '新品としての耐用年数')
  })
})

describe('手放した資産', () => {
  it('手放すまでの年度には、持っている資産として出す', () => {
    const db = book(2024, 2025)
    const id = createFixedAsset(db, asset(db))
    disposeFixedAsset(db, id, { kind: 'retirement', date: '2025-06-30' })
    expect(only(db, 2024)).toMatchObject({ disposal: null, lock: 'disposed', bookValue: 800_000 })
    expect(only(db, 2025)).toMatchObject({
      disposal: { kind: 'retirement', date: '2025-06-30', gain: null },
      openingBookValue: 800_000,
      bookValue: 0,
      current: { months: 6, depreciationAmount: 100_000 },
    })
    expect(only(db, 2026)).toMatchObject({ openingBookValue: 0, bookValue: 0, current: null })
    expect(() => updateFixedAsset(db, id, asset(db, { businessUseRatio: 50 }))).toThrow(
      '先に除却・売却を取り消してください',
    )
    updateFixedAsset(db, id, asset(db, { note: '廃棄業者へ' }))
    expect(db.select().from(fixedAssets).where(eq(fixedAssets.id, id)).all()[0]).toMatchObject({
      note: '廃棄業者へ',
      status: 'retired',
    })
  })
})
