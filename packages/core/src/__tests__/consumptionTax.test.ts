import { describe, it, expect } from 'vitest'
import { yen, type BusinessCategory, type TaxRate } from '@kanean/shared'
import {
  basePeriodTurnover,
  computeConsumptionTax,
  interimFilingCount,
  specialReliefOf,
  type ConsumptionSalesLine,
  type TaxableSales,
} from '../consumptionTax.js'

const line = (rate: TaxRate, category: BusinessCategory, gross: number): ConsumptionSalesLine => ({
  rate,
  category,
  gross: yen(gross),
})

describe('computeConsumptionTax — 簡易課税', () => {
  it('ゴールデン: 税込1,100万円@10%（第5種）→ 国390,000 / 地方110,000 / 合計500,000', () => {
    const r = computeConsumptionTax({ method: 'simplified', sales: [line(10, 5, 11_000_000)] })
    expect(r.taxBase.total).toBe(10_000_000)
    expect(r.salesTax.total).toBe(780_000)
    expect(r.purchaseCredit.total).toBe(390_000)
    expect(r.nationalTax).toBe(390_000)
    expect(r.localTax).toBe(110_000)
    expect(r.payable).toBe(500_000)
    expect(r.creditOptions).toEqual([
      {
        kind: 'only',
        box: '⑤',
        categories: [5],
        credit: { food: 0, reduced: 0, standard: 390_000, total: 390_000 },
      },
    ])
  })

  // 国税庁「令和8年分 消費税及び地方消費税の確定申告の手引き（簡易課税用）」の設例（国税商店）。
  // 小売業（第2種）の売上 軽減 10,240,000円・標準 7,680,000円と、配達用車両の売却（第4種）280,000円。
  it('手引きの設例と、付表4-3・付表5-3・第一表のすべての欄が一致する', () => {
    const r = computeConsumptionTax({
      method: 'simplified',
      sales: [line(8, 2, 10_240_000), line(10, 2, 7_680_000), line(10, 4, 280_000)],
    })
    // 付表4-3
    expect(r.taxableSales).toEqual({
      food: 0,
      reduced: 9_481_481,
      standard: 7_236_363,
      total: 16_717_844,
    }) // ①-1
    expect(r.taxBase).toEqual({
      food: 0,
      reduced: 9_481_000,
      standard: 7_236_000,
      total: 16_717_000,
    }) // ①
    expect(r.salesTax).toEqual({ food: 0, reduced: 591_614, standard: 564_408, total: 1_156_022 }) // ②
    expect(r.purchaseCredit).toEqual({
      food: 0,
      reduced: 473_291,
      standard: 451_526,
      total: 924_817,
    }) // ④
    expect(r.creditTotal.total).toBe(924_817) // ⑦
    expect(r.nationalTax).toBe(231_200) // ⑨
    expect(r.localTax).toBe(65_200) // ⑬
    expect(r.payable).toBe(296_400) // 第一表㉖
    expect(r.periodSales).toBe(16_717_844) // 第一表⑮
    // 付表5-3 Ⅲ(1)(2)
    expect(r.categories).toEqual([
      {
        category: 2,
        sales: { food: 0, reduced: 9_481_481, standard: 6_981_818, total: 16_463_299 },
        salesTax: { food: 0, reduced: 591_644, standard: 544_581, total: 1_136_225 },
        sharePercent: 98.4,
      },
      {
        category: 4,
        sales: { food: 0, reduced: 0, standard: 254_545, total: 254_545 },
        salesTax: { food: 0, reduced: 0, standard: 19_854, total: 19_854 },
        sharePercent: 1.5,
      },
    ])
    // 付表5-3 Ⅲ(3): 原則計算⑳より、1種類で75%以上の特例㉑のほうが控除額が大きい
    expect(r.creditOptions).toEqual([
      {
        kind: 'one75',
        box: '㉑',
        categories: [2],
        credit: { food: 0, reduced: 473_291, standard: 451_526, total: 924_817 },
      },
      {
        kind: 'principle',
        box: '⑳',
        categories: [2, 4],
        credit: { food: 0, reduced: 473_291, standard: 447_554, total: 920_845 },
      },
    ])
  })

  it('3種類以上の事業では、2種類で75%以上の特例も比べて最も有利な区分を選ぶ', () => {
    // 第1種 50%・第3種 30%・第5種 20%。第1種と第3種で80% → ㉓（第1種90%・残りは70%）
    const r = computeConsumptionTax({
      method: 'simplified',
      sales: [line(10, 1, 5_500_000), line(10, 3, 3_300_000), line(10, 5, 2_200_000)],
    })
    expect(r.salesTax.total).toBe(780_000)
    // 390,000×90% + (780,000−390,000)×70% = 351,000 + 273,000
    expect(r.creditOptions[0]).toMatchObject({
      kind: 'two75',
      box: '㉓',
      categories: [1, 3],
      credit: { total: 624_000 },
    })
    // 原則: 390,000×90% + 234,000×70% + 156,000×50% = 351,000 + 163,800 + 78,000
    expect(r.creditOptions.find((o) => o.kind === 'principle')?.credit.total).toBe(592_800)
    // 50%+20%=70% の組（第1種と第5種）は75%に届かないので選べない
    expect(r.creditOptions.map((o) => o.box)).toEqual(['㉓', '⑳'])
    expect(r.purchaseCredit.total).toBe(624_000)
  })

  it('返品・値引きは、みなし仕入率を掛ける前の税額と、控除税額の両方に反映する', () => {
    const r = computeConsumptionTax({
      method: 'simplified',
      sales: [line(10, 5, 11_000_000)],
      returns: [line(10, 5, 1_100_000)],
    })
    expect(r.taxBase.total).toBe(10_000_000) // 課税標準額からは引かない
    expect(r.returnTax.total).toBe(78_000) // ⑤ 1,100,000×7.8/110
    expect(r.creditBase.total).toBe(702_000) // 780,000 − 78,000
    expect(r.purchaseCredit.total).toBe(351_000) // 702,000×50%
    expect(r.creditTotal.total).toBe(429_000)
    expect(r.nationalTax).toBe(351_000)
    expect(r.periodSales).toBe(9_000_000) // ⑮ は返還等を引いた額
    expect(r.categories[0].sales.total).toBe(9_000_000)
  })

  it('貸倒れと貸倒回収の税額を、控除と売上税額に入れる', () => {
    const r = computeConsumptionTax({
      method: 'simplified',
      sales: [line(10, 5, 11_000_000)],
      badDebts: { 10: yen(110_000) },
      recovered: { 10: yen(55_000) },
    })
    expect(r.badDebtTax.total).toBe(7_800)
    expect(r.recoveredTax.total).toBe(3_900)
    expect(r.purchaseCredit.total).toBe(391_950) // (780,000+3,900)×50%
    expect(r.nationalTax).toBe(384_100) // 783,900 − 391,950 − 7,800 = 384,150
  })

  it('みなし仕入率は整数の割合で掛ける（第3種70%で1円少なくならない）', () => {
    // 課税標準額 5,000円 → 390円×70% = 273円（小数 0.7 を掛けると 272.99… になる）
    const r = computeConsumptionTax({ method: 'simplified', sales: [line(10, 3, 5_500)] })
    expect(r.salesTax.total).toBe(390)
    expect(r.purchaseCredit.total).toBe(273)
  })

  it('課税標準額は、税込の合計から求めて千円未満を切り捨てる', () => {
    const r = computeConsumptionTax({ method: 'simplified', sales: [line(10, 5, 1_100_999)] })
    expect(r.taxableSales.total).toBe(1_000_908) // 1,100,999×100/110
    expect(r.taxBase.total).toBe(1_000_000)
  })

  it('売上が無ければすべて 0', () => {
    const r = computeConsumptionTax({ method: 'simplified', sales: [] })
    expect(r.payable).toBe(0)
    expect(r.categories).toEqual([])
    expect(r.creditOptions).toEqual([])
  })
})

describe('computeConsumptionTax — 中間納付', () => {
  const sales = [line(10, 5, 11_000_000)] // 差引税額 390,000 / 譲渡割額 110,000

  it('中間納付を差し引いて、納付税額を出す', () => {
    const r = computeConsumptionTax({
      method: 'simplified',
      sales,
      interim: { national: yen(150_000), local: yen(42_300) },
    })
    expect(r.nationalPayable).toBe(240_000)
    expect(r.localPayable).toBe(67_700)
    expect(r.payable).toBe(307_700)
  })

  it('中間納付のほうが多ければ、還付になる', () => {
    const r = computeConsumptionTax({
      method: 'simplified',
      sales,
      interim: { national: yen(400_000), local: yen(112_800) },
    })
    expect(r.nationalPayable).toBe(0)
    expect(r.nationalInterimRefund).toBe(10_000)
    expect(r.localInterimRefund).toBe(2_800)
    expect(r.payable).toBe(-12_800)
  })
})

// 国税庁「飲食料品に係る２年間の消費税率引下げについて」（令和8年12月）の計算例。金額は国・地方の合計。
describe('computeConsumptionTax — 飲食料品の税率 1%', () => {
  const food = line(1, 2, 20_200_000) // 2,000万円（税20万円）
  const goods = line(10, 2, 3_300_000) // 300万円（税30万円）
  const eatIn = line(10, 4, 1_100_000) // 100万円（税10万円）

  it('簡易課税: 1% の売上は税額と同じ額を控除し、残りだけにみなし仕入率を掛ける（納付6万円）', () => {
    const r = computeConsumptionTax({ method: 'simplified', sales: [food, goods] })
    expect(r.salesTax).toEqual({ food: 156_000, reduced: 0, standard: 234_000, total: 390_000 })
    expect(r.purchaseCredit).toEqual({
      food: 156_000,
      reduced: 0,
      standard: 187_200,
      total: 343_200,
    })
    expect(r.payable).toBe(60_000)
    expect(r.periodSales).toBe(23_000_000)
  })

  it('外食（第4種）もあるとき: 原則計算の控除は 20万円＋30万円（Q&A 問3-6）', () => {
    const r = computeConsumptionTax({ method: 'simplified', sales: [food, goods, eatIn] })
    const principle = r.creditOptions.find((o) => o.kind === 'principle')!
    expect(principle.credit).toEqual({
      food: 156_000,
      reduced: 0,
      standard: 234_000,
      total: 390_000,
    }) // 20万円＋30万円の国税分
  })

  it('75% ルールは、1% の売上を除いて判定する（Q&A 問3-7: 800万円÷1,000万円＝80%）', () => {
    const r = computeConsumptionTax({
      method: 'simplified',
      sales: [line(1, 2, 25_250_000), line(10, 2, 8_800_000), line(10, 4, 2_200_000)],
    })
    expect(r.categories.map((c) => [c.category, c.sharePercent])).toEqual([
      [2, 80],
      [4, 20],
    ])
    expect(r.creditOptions[0]).toEqual({
      kind: 'one75',
      box: '㉑',
      categories: [2],
      credit: { food: 195_000, reduced: 0, standard: 624_000, total: 819_000 },
    })
  })

  it('3割特例でも、1% の売上の税額は全額控除する', () => {
    const r = computeConsumptionTax({ method: 'special30', sales: [food, goods] })
    expect(r.purchaseCredit).toEqual({
      food: 156_000,
      reduced: 0,
      standard: 163_800,
      total: 319_800,
    })
  })

  it('1% の売上だけなら、納める税額は無い', () => {
    const r = computeConsumptionTax({ method: 'simplified', sales: [food] })
    expect(r.categories).toEqual([])
    expect(r.payable).toBe(0)
  })

  it('値引き・貸倒れがあっても、1% の分は納付も還付も貸倒れの税額だけになる', () => {
    const r = computeConsumptionTax({
      method: 'simplified',
      sales: [food],
      returns: [line(1, 2, 101_000)],
      badDebts: { 1: yen(202_000) },
    })
    expect(r.nationalTax).toBe(0)
    expect(r.nationalRefund).toBe(1_560) // 202,000 × 0.78/101
  })
})

describe('computeConsumptionTax — 2割特例・3割特例', () => {
  it('2割特例: 売上税額の2割（手引きの例: 売上700万円・税70万円 → 14万円）', () => {
    const r = computeConsumptionTax({ method: 'special20', sales: [line(10, 5, 7_700_000)] })
    expect(r.salesTax.total).toBe(546_000)
    expect(r.purchaseCredit.total).toBe(436_800)
    expect(r.nationalTax).toBe(109_200)
    expect(r.localTax).toBe(30_800)
    expect(r.payable).toBe(140_000)
  })

  it('3割特例: 売上税額の3割', () => {
    const r = computeConsumptionTax({ method: 'special30', sales: [line(10, 5, 7_700_000)] })
    expect(r.payable).toBe(210_000)
  })

  it('個人が使える年分: 2割特例は令和5〜8年分、3割特例は令和9・10年分', () => {
    expect([2022, 2023, 2026, 2027, 2028, 2029].map(specialReliefOf)).toEqual([
      null,
      'special20',
      'special20',
      'special30',
      'special30',
      null,
    ])
  })
})

describe('interimFilingCount — 翌年の中間申告', () => {
  it('差引税額（国税）が48万円・400万円・4,800万円を超えると回数が増える', () => {
    expect(
      [480_000, 480_100, 4_000_000, 4_000_100, 48_000_100].map((n) => interimFilingCount(yen(n))),
    ).toEqual([0, 1, 1, 3, 11])
  })
})

describe('basePeriodTurnover — 基準期間の課税売上高', () => {
  const sales = (over: Partial<TaxableSales>): TaxableSales => ({
    sales: [],
    assetSales: [],
    returns: [],
    badDebts: {},
    exports: yen(0),
    exportReturns: yen(0),
    nonTaxable: yen(0),
    outOfScope: yen(0),
    ...over,
  })

  // 国税庁「令和8年分 消費税及び地方消費税の確定申告の手引き」の計算例: 1〜9月は免税で 7,500,000円、10月から課税で 3,300,000円。
  it('手引きの計算例: 免税だった月の売上はそのまま、課税事業者になってからは税抜き', () => {
    const untaxed = sales({ sales: [line(10, 5, 7_500_000)] })
    const taxed = sales({ sales: [line(10, 5, 3_300_000)] })
    expect(basePeriodTurnover({ untaxed, taxed })).toBe(10_500_000)
    expect(basePeriodTurnover({ untaxed, taxed: null })).toBe(7_500_000)
    expect(basePeriodTurnover({ untaxed: null, taxed })).toBe(3_000_000)
  })

  it('輸出の免税売上を足し、返品を引く。非課税と対象外は数えない', () => {
    const of = sales({
      sales: [line(10, 5, 8_800_000)],
      returns: [line(10, 5, 110_000)],
      exports: yen(4_100_000),
      exportReturns: yen(100_000),
      nonTaxable: yen(50_000),
      outOfScope: yen(30_000),
    })
    expect(basePeriodTurnover({ untaxed: null, taxed: of })).toBe(8_000_000 - 100_000 + 4_000_000)
    expect(basePeriodTurnover({ untaxed: of, taxed: null })).toBe(8_800_000 - 110_000 + 4_000_000)
  })

  it('輸出の免税売上は、この期間の課税売上高に入り、税額には影響しない', () => {
    const domestic = computeConsumptionTax({
      method: 'simplified',
      sales: [line(10, 5, 8_800_000)],
    })
    const both = computeConsumptionTax({
      method: 'simplified',
      sales: [line(10, 5, 8_800_000)],
      exports: yen(4_000_000),
    })
    expect(both.periodSales).toBe(12_000_000)
    expect({ ...both, periodSales: 0 }).toEqual({ ...domestic, periodSales: 0 })
  })
})
