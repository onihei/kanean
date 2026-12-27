import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { yen } from '@kanean/shared'
import { DbRouter, type DataDb } from '../../db/router.js'
import { seedDataPlane } from '../../db/data/seed.js'
import { accounts, fiscalYears, taxCategories } from '../../db/data/schema.js'
import { createManualEntry } from '../../journal/manualEntry.js'
import { updateBusinessSettings } from '../../masters/businessSettings.js'
import {
  buildConsumptionTaxReturn,
  collectTaxableSales,
  saveConsumptionInputs,
} from '../consumptionTax.js'
import { updateTaxProfile } from '../profile.js'

let tmp: string

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-shouhi-'))
  process.env.DATA_DIR = tmp
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

function setup(...years: number[]): { db: DataDb; fyIds: number[] } {
  const db = new DbRouter().bookDb('u_shouhi')
  seedDataPlane(db)
  const fyIds = (years.length ? years : [2026]).map(
    (y) =>
      db
        .insert(fiscalYears)
        .values({ startDate: `${y}-01-01`, endDate: `${y}-12-31`, status: 'open', createdAt: 'x' })
        .returning()
        .all()[0].id,
  )
  return { db, fyIds }
}

/** 普通預金と売上高の仕訳を、税区分を付けて計上する。 */
function post(
  db: DataDb,
  fyId: number,
  code: string,
  amount: number,
  side: 'debit' | 'credit' = 'credit',
  year = 2026,
  accountName = '売上高',
  day = '06-01',
) {
  const account = (name: string) =>
    db
      .select()
      .from(accounts)
      .all()
      .find((a) => a.name === name)!.id
  const category = db
    .select()
    .from(taxCategories)
    .all()
    .find((c) => c.code === code)!.id
  createManualEntry(db, {
    fiscalYearId: fyId,
    entryDate: `${year}-${day}`,
    lines: [
      { side, accountId: account(accountName), amount, taxCategoryId: category },
      { side: side === 'debit' ? 'credit' : 'debit', accountId: account('普通預金'), amount },
    ],
  })
}

describe('buildConsumptionTaxReturn — 帳簿から申告額を作る', () => {
  it('ゴールデン: 税込1,100万円@10%（第5種）→ 国390,000 / 地方110,000 / 合計500,000', () => {
    const { db, fyIds } = setup()
    updateTaxProfile(db, fyIds[0], { taxMethod: 'simplified', taxBusinessCategory: 5 })
    post(db, fyIds[0], 'SALE_10', 11_000_000)
    const r = buildConsumptionTaxReturn(db, fyIds[0])
    expect(r).toMatchObject({
      year: 2026,
      businessCategory: 5,
      businessCategorySet: true,
      note: null,
    })
    expect(r.calc).toMatchObject({ nationalTax: 390_000, localTax: 110_000, payable: 500_000 })
  })

  it('事業区分は設定の値を使う（第3種＝みなし仕入率70%）', () => {
    const { db, fyIds } = setup()
    updateTaxProfile(db, fyIds[0], { taxMethod: 'simplified', taxBusinessCategory: 3 })
    post(db, fyIds[0], 'SALE_10', 11_000_000)
    const { calc } = buildConsumptionTaxReturn(db, fyIds[0])
    expect(calc?.purchaseCredit.total).toBe(546_000)
    expect(calc?.payable).toBe(300_000)
  })

  it('税区分で指定した事業区分は、設定より優先する（車両の売却＝第4種）', () => {
    const { db, fyIds } = setup()
    updateTaxProfile(db, fyIds[0], { taxMethod: 'simplified', taxBusinessCategory: 2 })
    post(db, fyIds[0], 'SALE_8', 10_240_000)
    post(db, fyIds[0], 'SALE_10', 7_680_000)
    post(db, fyIds[0], 'SALE_10_C4', 280_000)
    const { calc } = buildConsumptionTaxReturn(db, fyIds[0])
    // 国税庁の手引き（令和8年分・簡易課税用）の設例と同じ金額になる。
    expect(calc?.categories.map((c) => c.category)).toEqual([2, 4])
    expect(calc).toMatchObject({ nationalTax: 231_200, localTax: 65_200, payable: 296_400 })
  })

  it('固定資産を売ったあとで簡易課税に変えても、代金は第4種で計算する', () => {
    const { db, fyIds } = setup()
    updateTaxProfile(db, fyIds[0], { taxMethod: 'simplified', taxBusinessCategory: 5 })
    post(db, fyIds[0], 'SALE_10', 6_600_000)
    // 免税や一般課税のときに記録した仕訳には、事業区分が付いていない。
    post(db, fyIds[0], 'SALE_10', 2_200_000, 'credit', 2026, '事業主借')
    expect(collectTaxableSales(db, fyIds[0], 5)).toMatchObject({
      sales: [{ category: 5 }],
      assetSales: [{ category: 4, gross: 2_200_000 }],
    })
    // 国税 624,000 −（468,000×50% ＋ 156,000×60%）＝ 296,400、地方 83,600。
    expect(buildConsumptionTaxReturn(db, fyIds[0]).calc).toMatchObject({
      nationalTax: 296_400,
      localTax: 83_600,
      payable: 380_000,
    })
  })

  it('飲食料品の 1% の売上は、税額の全額を控除する（国税庁の計算例: 納付6万円）', () => {
    const { db, fyIds } = setup(2027)
    updateTaxProfile(db, fyIds[0], { taxMethod: 'simplified', taxBusinessCategory: 2 })
    post(db, fyIds[0], 'SALE_1', 20_200_000, 'credit', 2027)
    post(db, fyIds[0], 'SALE_10', 3_300_000, 'credit', 2027)
    const { calc } = buildConsumptionTaxReturn(db, fyIds[0])
    expect(calc?.taxableSales).toEqual({
      food: 20_000_000,
      reduced: 0,
      standard: 3_000_000,
      total: 23_000_000,
    })
    expect(calc?.payable).toBe(60_000)
  })

  it('返品・貸倒れ・取消仕訳を、それぞれの欄に集める', () => {
    const { db, fyIds } = setup()
    updateTaxProfile(db, fyIds[0], { taxMethod: 'simplified', taxBusinessCategory: 5 })
    post(db, fyIds[0], 'SALE_10', 12_100_000)
    post(db, fyIds[0], 'SALE_10', 1_100_000, 'debit') // 取消
    post(db, fyIds[0], 'SALE_10_RET', 220_000, 'debit') // 値引き
    post(db, fyIds[0], 'SALE_10_BAD', 110_000, 'debit') // 貸倒れ
    const { calc } = buildConsumptionTaxReturn(db, fyIds[0])
    expect(calc?.taxBase.total).toBe(10_000_000)
    expect(calc?.returnTax.total).toBe(15_600)
    expect(calc?.badDebtTax.total).toBe(7_800)
  })

  it('固定資産を売った代金は事業の売上と分け、税額には入れる。税のかからない収入も分けて集める', () => {
    const { db, fyIds } = setup()
    updateTaxProfile(db, fyIds[0], { taxMethod: 'simplified', taxBusinessCategory: 5 })
    post(db, fyIds[0], 'SALE_10', 11_000_000)
    post(db, fyIds[0], 'SALE_10', 55_000, 'credit', 2026, '雑収入')
    post(db, fyIds[0], 'SALE_10_C4', 330_000, 'credit', 2026, '事業主借')
    post(db, fyIds[0], 'NONTAX_SALE', 8_000, 'credit', 2026, '雑収入')
    post(db, fyIds[0], 'OUT', 5_000, 'credit', 2026, '雑収入')
    post(db, fyIds[0], 'OUT', 100_000, 'credit', 2026, '事業主借') // 収入の科目ではないので、どこにも入らない
    expect(collectTaxableSales(db, fyIds[0], 5)).toEqual({
      sales: [{ rate: 10, category: 5, gross: 11_055_000 }],
      assetSales: [{ rate: 10, category: 4, gross: 330_000 }],
      returns: [],
      badDebts: {},
      exports: 0,
      exportReturns: 0,
      nonTaxable: 8_000,
      outOfScope: 5_000,
    })
    expect(buildConsumptionTaxReturn(db, fyIds[0]).calc?.taxBase.total).toBe(10_350_000)
  })

  it('免税・一般課税は計算せず、理由を返す', () => {
    const { db, fyIds } = setup()
    post(db, fyIds[0], 'SALE_10', 11_000_000)
    updateTaxProfile(db, fyIds[0], { taxMethod: 'exempt' })
    expect(buildConsumptionTaxReturn(db, fyIds[0])).toMatchObject({
      calc: null,
      note: expect.stringContaining('免税'),
    })
    updateTaxProfile(db, fyIds[0], { taxMethod: 'general' })
    expect(buildConsumptionTaxReturn(db, fyIds[0])).toMatchObject({
      calc: null,
      note: expect.stringContaining('一般課税'),
    })
  })
})

describe('buildConsumptionTaxReturn — 2割特例・3割特例', () => {
  it('特例を適用すると売上税額の2割になり、簡易課税との差を比べられる', () => {
    const { db, fyIds } = setup()
    updateTaxProfile(db, fyIds[0], { taxMethod: 'simplified', taxBusinessCategory: 5 })
    post(db, fyIds[0], 'SALE_10', 11_000_000)
    expect(buildConsumptionTaxReturn(db, fyIds[0]).alternative).toEqual({
      method: 'special20',
      payable: 200_000,
    })

    saveConsumptionInputs(db, fyIds[0], { specialRelief: true, basePeriodSales: yen(8_000_000) })
    const r = buildConsumptionTaxReturn(db, fyIds[0])
    expect(r.calc).toMatchObject({
      method: 'special20',
      nationalTax: 156_000,
      localTax: 44_000,
      payable: 200_000,
    })
    expect(r.specialRelief).toEqual({ rate: 20, applied: true, withinSalesLimit: true })
    expect(r.alternative).toEqual({ method: 'simplified', payable: 500_000 })
  })

  it('簡易課税を選んでいなくても（一般課税）、特例なら計算できる', () => {
    const { db, fyIds } = setup()
    updateTaxProfile(db, fyIds[0], { taxMethod: 'general' })
    post(db, fyIds[0], 'SALE_10', 11_000_000)
    saveConsumptionInputs(db, fyIds[0], { specialRelief: true })
    expect(buildConsumptionTaxReturn(db, fyIds[0])).toMatchObject({
      calc: { method: 'special20', payable: 200_000 },
      alternative: null,
    })
  })

  it('2027年分は3割特例、2029年分は特例なし', () => {
    const { db, fyIds } = setup(2027, 2029)
    for (const id of fyIds) {
      updateTaxProfile(db, id, { taxMethod: 'general' })
      saveConsumptionInputs(db, id, { specialRelief: true })
    }
    expect(buildConsumptionTaxReturn(db, fyIds[0]).specialRelief).toMatchObject({
      rate: 30,
      applied: true,
    })
    expect(buildConsumptionTaxReturn(db, fyIds[1])).toMatchObject({
      specialRelief: null,
      calc: null,
    })
  })

  it('基準期間の課税売上高は、入力が無ければ帳簿の前々年から求める', () => {
    const { db, fyIds } = setup(2024, 2026)
    updateTaxProfile(db, fyIds[0], { taxMethod: 'simplified', taxBusinessCategory: 5 })
    post(db, fyIds[0], 'SALE_10', 13_200_000, 'credit', 2024)
    expect(buildConsumptionTaxReturn(db, fyIds[1])).toMatchObject({
      basePeriod: { year: 2024, sales: 12_000_000, source: 'book', untaxed: null },
      specialRelief: { withinSalesLimit: false },
    })
    saveConsumptionInputs(db, fyIds[1], { basePeriodSales: yen(9_000_000) })
    expect(buildConsumptionTaxReturn(db, fyIds[1]).basePeriod).toEqual({
      year: 2024,
      sales: 9_000_000,
      source: 'input',
      untaxed: null,
    })
  })
})

describe('buildConsumptionTaxReturn — 免税だった年と、課税事業者になった年', () => {
  it('前々年が免税なら、売上を税抜きにせずに数える（10,500,000円 → 2割特例は使えない）', () => {
    const { db, fyIds } = setup(2024, 2026)
    updateTaxProfile(db, fyIds[1], { taxMethod: 'simplified', taxBusinessCategory: 5 })
    updateTaxProfile(db, fyIds[0], { taxMethod: 'exempt' })
    post(db, fyIds[0], 'SALE_10', 10_500_000, 'credit', 2024)
    post(db, fyIds[1], 'SALE_10', 9_900_000)
    const r = buildConsumptionTaxReturn(db, fyIds[1])
    expect(r.basePeriod).toEqual({ year: 2024, sales: 10_500_000, source: 'book', untaxed: 'all' })
    expect(r.specialRelief).toEqual({ rate: 20, applied: false, withinSalesLimit: false })
    expect(r.calc?.payable).toBe(450_000)
    expect(r.alternative).toBeNull() // 使えない方法とは比べない
  })

  // 国税庁の手引きの計算例（1〜9月 7,500,000円は免税、10〜12月 3,300,000円は課税 → 10,500,000円）
  it('前々年の途中で課税事業者になっていれば、その前と後で数え方を分ける', () => {
    const { db, fyIds } = setup(2024, 2026)
    updateTaxProfile(db, fyIds[0], { taxableFrom: '2024-10-01' })
    post(db, fyIds[0], 'SALE_10', 7_500_000, 'credit', 2024, '売上高', '09-30')
    post(db, fyIds[0], 'SALE_10', 3_300_000, 'credit', 2024, '売上高', '10-01')
    expect(buildConsumptionTaxReturn(db, fyIds[1]).basePeriod).toEqual({
      year: 2024,
      sales: 10_500_000,
      source: 'book',
      untaxed: 'part',
    })
  })

  it('年の途中で課税事業者になった年は、その日からの売上だけで計算する（月55万円・7月から・2割特例 → 60,000円）', () => {
    const { db, fyIds } = setup()
    updateTaxProfile(db, fyIds[0], {
      taxMethod: 'simplified',
      taxBusinessCategory: 5,
      taxableFrom: '2026-07-01',
    })
    for (let month = 1; month <= 12; month++)
      post(
        db,
        fyIds[0],
        'SALE_10',
        550_000,
        'credit',
        2026,
        '売上高',
        `${String(month).padStart(2, '0')}-20`,
      )
    saveConsumptionInputs(db, fyIds[0], { specialRelief: true, basePeriodSales: yen(6_000_000) })
    const r = buildConsumptionTaxReturn(db, fyIds[0])
    expect(r.taxableFrom).toBe('2026-07-01')
    expect(r.calc).toMatchObject({
      nationalTax: 46_800,
      localTax: 13_200,
      payable: 60_000,
      periodSales: 3_000_000,
    })
  })

  it('輸出の免税売上は課税売上高に入り、特例を使えるかの判定にも入る（国内880万円＋海外400万円 → 1,200万円）', () => {
    const { db, fyIds } = setup(2024, 2026)
    updateTaxProfile(db, fyIds[0], { taxMethod: 'simplified', taxBusinessCategory: 5 })
    post(db, fyIds[0], 'SALE_10', 8_800_000, 'credit', 2024)
    post(db, fyIds[0], 'SALE_0', 4_100_000, 'credit', 2024)
    post(db, fyIds[0], 'SALE_0_RET', 100_000, 'debit', 2024)
    expect(buildConsumptionTaxReturn(db, fyIds[0]).calc).toMatchObject({
      payable: 400_000,
      periodSales: 12_000_000,
    })
    expect(collectTaxableSales(db, fyIds[0], 5)).toMatchObject({
      exports: 4_100_000,
      exportReturns: 100_000,
      nonTaxable: 0,
    })
    const next = buildConsumptionTaxReturn(db, fyIds[1])
    expect(next.basePeriod.sales).toBe(12_000_000)
    expect(next.specialRelief?.withinSalesLimit).toBe(false)
  })
})

describe('buildConsumptionTaxReturn — 設定の方式を使えない年', () => {
  const problem = (db: DataDb, id: number) => buildConsumptionTaxReturn(db, id).methodProblem

  it('簡易課税は、前々年の課税売上が5,000万円を超えると使えない', () => {
    const { db, fyIds } = setup()
    updateTaxProfile(db, fyIds[0], { taxMethod: 'simplified', taxBusinessCategory: 5 })
    expect(problem(db, fyIds[0])).toBeNull() // 前々年の額が分からない
    saveConsumptionInputs(db, fyIds[0], { basePeriodSales: yen(50_000_000) })
    expect(problem(db, fyIds[0])).toBeNull()
    saveConsumptionInputs(db, fyIds[0], { basePeriodSales: yen(50_000_001) })
    expect(problem(db, fyIds[0])).toBe(
      '2024年の課税売上が5,000万円を超えているので、2026年分は簡易課税を使えません',
    )
  })

  it('2割特例は、前々年の課税売上が1,000万円を超えると使えない（使わない設定なら言わない）', () => {
    const { db, fyIds } = setup()
    updateTaxProfile(db, fyIds[0], { taxMethod: 'simplified', taxBusinessCategory: 5 })
    saveConsumptionInputs(db, fyIds[0], { basePeriodSales: yen(10_000_001) })
    expect(problem(db, fyIds[0])).toBeNull()
    saveConsumptionInputs(db, fyIds[0], { specialRelief: true })
    expect(problem(db, fyIds[0])).toContain('2割特例を使えません')
  })

  it('免税は、前々年の課税売上が1,000万円を超えるか、インボイスの登録をしていると使えない', () => {
    const { db, fyIds } = setup()
    updateTaxProfile(db, fyIds[0], { taxMethod: 'exempt' })
    saveConsumptionInputs(db, fyIds[0], { basePeriodSales: yen(10_000_000) })
    expect(problem(db, fyIds[0])).toBeNull()
    saveConsumptionInputs(db, fyIds[0], { basePeriodSales: yen(10_000_001) })
    expect(problem(db, fyIds[0])).toContain('消費税の申告が必要です')
    updateBusinessSettings(db, { invoiceRegNo: 'T1234567890123' })
    expect(problem(db, fyIds[0])).toContain('インボイスの登録番号')
  })

  it('あとの年度で課税事業者になっていれば、登録したのはその年とみて、前の免税の年には言わない', () => {
    const { db, fyIds } = setup(2025, 2026)
    updateBusinessSettings(db, { invoiceRegNo: 'T1234567890123' })
    updateTaxProfile(db, fyIds[0], { taxMethod: 'exempt' })
    expect(problem(db, fyIds[0])).toBeNull()
    updateTaxProfile(db, fyIds[1], { taxMethod: 'exempt' })
    expect(problem(db, fyIds[0])).toContain('インボイスの登録番号')
  })
})

describe('saveConsumptionInputs', () => {
  it('中間納付は納付額から引き、翌年の中間申告の回数を返す', () => {
    const { db, fyIds } = setup()
    updateTaxProfile(db, fyIds[0], { taxMethod: 'simplified', taxBusinessCategory: 5 })
    post(db, fyIds[0], 'SALE_10', 22_000_000)
    saveConsumptionInputs(db, fyIds[0], {
      interimNational: yen(300_000),
      interimLocal: yen(84_600),
    })
    const r = buildConsumptionTaxReturn(db, fyIds[0])
    expect(r.calc?.payable).toBe(1_000_000 - 384_600)
    expect(r.nextYearInterimCount).toBe(1) // 差引税額 780,000 は48万円超・400万円以下
  })

  it('送った項目だけを更新する', () => {
    const { db, fyIds } = setup()
    saveConsumptionInputs(db, fyIds[0], { interimNational: yen(100_000) })
    saveConsumptionInputs(db, fyIds[0], { specialRelief: true })
    expect(buildConsumptionTaxReturn(db, fyIds[0]).inputs).toEqual({
      specialRelief: true,
      basePeriodSales: null,
      interimNational: 100_000,
      interimLocal: 0,
    })
  })

  it('マイナスや、百円単位でない中間納付額は受け付けない', () => {
    const { db, fyIds } = setup()
    expect(() => saveConsumptionInputs(db, fyIds[0], { interimNational: yen(150) })).toThrow(
      '100円単位',
    )
    expect(() => saveConsumptionInputs(db, fyIds[0], { basePeriodSales: yen(-1) })).toThrow('0以上')
  })
})
