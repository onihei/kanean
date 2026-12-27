import { describe, it, expect } from 'vitest'
import { DEPRECIATION_METHODS, yen } from '@kanean/shared'
import { minorAssetAnnualCap, monthsInBusiness } from '../taxYear.js'
import {
  assetSchedule,
  convertedBookValue,
  methodRefusal,
  openingBookValueOf,
  privateUseYears,
  resolveRates,
  type AssetFacts,
  type AssetTerms,
  type AssetYear,
} from '../assetSchedule.js'

const terms = (t: Partial<AssetTerms> & { cost?: number }): AssetTerms => ({
  method: 'straight_line',
  acquisitionCost: yen(t.cost ?? 1_000_000),
  serviceStart: '2024-01-01',
  usefulLife: null,
  businessUseRatio: 100,
  ...t,
})
const schedule = (t: Parameters<typeof terms>[0]): AssetYear[] => assetSchedule(terms(t))!
const amounts = (years: AssetYear[]) => years.map((y) => y.depreciationAmount)
const special = (used: number, cap = 3_000_000) => ({ used: yen(used), cap: yen(cap) })

describe('定額法', () => {
  // depreciation-spec §2.5。取得1,508,300・中古2年・2021年8月から・事業50%。
  it('ゴールデン: マツダ2 の全期間（経費219,960・残高1）', () => {
    const years = schedule({
      cost: 1_508_300,
      serviceStart: '2021-08-10',
      usefulLife: 2,
      businessUseRatio: 50,
    })
    expect(years).toMatchObject([
      {
        year: 2021,
        months: 5,
        openingBookValue: 1_508_300,
        depreciationAmount: 314_230,
        businessAmount: 157_115,
        closingBookValue: 1_194_070,
      },
      {
        year: 2022,
        months: 12,
        openingBookValue: 1_194_070,
        depreciationAmount: 754_150,
        closingBookValue: 439_920,
      },
      {
        year: 2023,
        months: 12,
        openingBookValue: 439_920,
        depreciationAmount: 439_919,
        businessAmount: 219_960,
        householdAmount: 219_959,
        closingBookValue: 1,
      },
    ])
  })

  it('備忘価額の1円を残して償却し終える', () => {
    const years = schedule({ usefulLife: 5 })
    expect(amounts(years)).toEqual([200_000, 200_000, 200_000, 200_000, 199_999])
    expect(years.at(-1)!.closingBookValue).toBe(1)
  })

  it('償却率を決められなければ計算しない', () => {
    expect(assetSchedule(terms({ usefulLife: null }))).toBeNull()
    expect(assetSchedule(terms({ usefulLife: 51 }))).toBeNull()
    expect(assetSchedule(terms({ method: 'old_declining_balance', usefulLife: 5 }))).toBeNull()
    expect(resolveRates({ method: 'straight_line', usefulLife: 5, rate: 0.3 })).toEqual({
      rate: 0.3,
    })
    expect(resolveRates({ method: 'straight_line', usefulLife: 5, rate: 0.1234567 })).toBeNull()
  })

  it('償却費が0円になるほど安くても終わる', () => {
    expect(schedule({ cost: 10, usefulLife: 50 }).length).toBeLessThanOrEqual(101)
  })
})

describe('定率法', () => {
  it('ゴールデン: 国税庁 No.5410 の例（取得100万・10年）。7年目から改定償却', () => {
    const years = schedule({ method: 'declining_balance', usefulLife: 10 })
    expect(amounts(years)).toEqual([
      200_000, 160_000, 128_000, 102_400, 81_920, 65_536, 65_536, 65_536, 65_536, 65_535,
    ])
    expect(years.at(-1)!.closingBookValue).toBe(1)
  })

  it('短い耐用年数（4年・2年）', () => {
    expect(amounts(schedule({ method: 'declining_balance', usefulLife: 4 }))).toEqual([
      500_000, 250_000, 125_000, 124_999,
    ])
    expect(
      amounts(schedule({ method: 'declining_balance', cost: 100_000, usefulLife: 2 })),
    ).toEqual([99_999])
  })

  it('3年以上は、ちょうど耐用年数で償却し終える（改定償却率・保証率の転記検査）', () => {
    for (let n = 3; n <= 50; n++) {
      const years = schedule({ method: 'declining_balance', cost: 100_000_000, usefulLife: n })
      // 端数は切り上げるので、最終年に残るのは備忘の1円だけ（§9）。
      expect(years[n - 1].closingBookValue, `耐用年数${n}`).toBe(1)
      expect(years[n - 2].closingBookValue, `耐用年数${n}`).toBeGreaterThan(1_000_000)
    }
  })
})

describe('旧定額法（平成19年3月31日以前に取得した資産）', () => {
  it('取得価額の95%まで償却したら、残りの5%を翌年から5年で均等に償却する', () => {
    // 木造22年（0.046）・1,000万円・2005年4月から。満額は 10,000,000×0.9×0.046=414,000。
    const years = schedule({
      method: 'old_straight_line',
      cost: 10_000_000,
      usefulLife: 22,
      serviceStart: '2005-04-01',
    })
    expect(years[0]).toMatchObject({ year: 2005, months: 9, depreciationAmount: 310_500 })
    expect(years[1].depreciationAmount).toBe(414_000)
    expect(years.find((y) => y.year === 2028)).toMatchObject({
      depreciationAmount: 81_500,
      closingBookValue: 500_000,
    })
    expect(amounts(years.filter((y) => y.year > 2028))).toEqual([
      100_000, 100_000, 100_000, 100_000, 99_999,
    ])
    expect(years.at(-1)!.closingBookValue).toBe(1)
  })
})

describe('一括償却・少額特例', () => {
  it('一括償却は使い始めた月によらず3年均等。1・2年目は端数を切り上げ、3年目に残りを償却する', () => {
    // 1年目 126,667・残り 253,333 は、国税庁の手引きの帳票の例。
    const years = schedule({ method: 'lump_sum', cost: 380_000, serviceStart: '2024-11-20' })
    expect(years).toMatchObject([
      { year: 2024, depreciationAmount: 126_667, closingBookValue: 253_333 },
      { year: 2025, depreciationAmount: 126_667, closingBookValue: 126_666 },
      { year: 2026, depreciationAmount: 126_666, closingBookValue: 0 },
    ])
  })

  it('同じ年に使い始めた一括償却資産は、合計を3で割った額に合うように分ける', () => {
    // 100,000 + 130,000 + 150,001 = 380,001 → 1年目は ⌈380,001 ÷ 3⌉ = 126,667
    const costs = [100_000, 130_000, 150_001]
    const each = costs.map((cost, i) =>
      amounts(
        schedule({
          method: 'lump_sum',
          cost,
          lumpSumBefore: yen(costs.slice(0, i).reduce((t, c) => t + c, 0)),
        }),
      ),
    )
    expect(each).toEqual([
      [33_334, 33_334, 33_332],
      [43_333, 43_333, 43_334],
      [50_000, 50_000, 50_001],
    ])
    expect([0, 1, 2].map((year) => each.reduce((t, a) => t + a[year], 0))).toEqual([
      126_667, 126_667, 126_667,
    ])
  })

  it('一括償却は途中で手放しても3年続ける', () => {
    expect(
      schedule({ method: 'lump_sum', cost: 180_000, disposedDate: '2024-06-30' }),
    ).toHaveLength(3)
  })

  it('少額特例は使い始めた年に全額', () => {
    expect(
      schedule({ method: 'minor_special', cost: 250_000, businessUseRatio: 80 }),
    ).toMatchObject([
      {
        year: 2024,
        depreciationAmount: 250_000,
        businessAmount: 200_000,
        householdAmount: 50_000,
        closingBookValue: 0,
      },
    ])
  })

  it('家で使う分は、どの方法でも経費にしない', () => {
    expect(schedule({ method: 'lump_sum', cost: 150_000, businessUseRatio: 70 })[0]).toMatchObject({
      businessAmount: 35_000,
      householdAmount: 15_000,
    })
  })
})

describe('任意償却（開業費）', () => {
  it('決めた年に決めた額だけ償却し、残りより多くは償却しない', () => {
    const years = schedule({
      method: 'voluntary',
      cost: 300_000,
      chosen: { 2026: 250_000, 2024: 100_000, 2025: 0 },
    })
    expect(years).toMatchObject([
      { year: 2024, depreciationAmount: 100_000, closingBookValue: 200_000 },
      { year: 2026, depreciationAmount: 200_000, closingBookValue: 0 },
    ])
  })

  it('決めていなければ償却しない', () => {
    expect(schedule({ method: 'voluntary', cost: 300_000 })).toEqual([])
  })
})

describe('途中から計算を続ける', () => {
  it('前の年の決算書の未償却残高から続ける', () => {
    const years = schedule({
      cost: 600_000,
      usefulLife: 5,
      serviceStart: '2023-07-01',
      opening: { year: 2025, bookValue: yen(419_990) },
    })
    expect(years[0]).toMatchObject({
      year: 2025,
      openingBookValue: 419_990,
      depreciationAmount: 120_000,
      closingBookValue: 299_990,
    })
    expect(years.at(-1)!.closingBookValue).toBe(1)
  })

  it('定率法は、引き継ぐ前に入った改定償却を引き継ぐ', () => {
    const whole = schedule({ method: 'declining_balance', usefulLife: 10 })
    const from = whole[8]
    const rest = schedule({
      method: 'declining_balance',
      usefulLife: 10,
      opening: { year: from.year, bookValue: from.openingBookValue },
    })
    expect(rest).toEqual(whole.slice(8))
  })

  it('予定では償却し終えていても、残高があれば続ける', () => {
    expect(
      schedule({
        cost: 100_000,
        usefulLife: 2,
        serviceStart: '2020-01-01',
        opening: { year: 2025, bookValue: yen(30_000) },
      }),
    ).toMatchObject([{ year: 2025, depreciationAmount: 29_999 }])
  })

  it('一括償却は残りの年だけ。端数の付け方が違っても、3年目に残りを全部償却する', () => {
    const rest = schedule({
      method: 'lump_sum',
      cost: 100_000,
      serviceStart: '2024-05-01',
      opening: { year: 2025, bookValue: yen(66_666) },
    })
    expect(rest).toMatchObject([
      { year: 2025, depreciationAmount: 33_334, closingBookValue: 33_332 },
      { year: 2026, depreciationAmount: 33_332, closingBookValue: 0 },
    ])
  })
})

describe('途中で手放した年', () => {
  it('手放した月まで月割りし、円未満を切り上げる', () => {
    // 取得250,000・5年・6月から9月まで。
    expect(
      schedule({
        cost: 250_000,
        usefulLife: 5,
        serviceStart: '2024-06-01',
        businessUseRatio: 80,
        disposedDate: '2024-09-01',
      }),
    ).toMatchObject([
      {
        year: 2024,
        months: 4,
        depreciationAmount: 16_667,
        householdAmount: 3_333,
        businessAmount: 13_334,
        closingBookValue: 233_333,
      },
    ])
    expect(schedule({ cost: 600_000, usefulLife: 5, disposedDate: '2025-06-30' })).toMatchObject([
      { year: 2024, depreciationAmount: 120_000 },
      { year: 2025, months: 6, depreciationAmount: 60_000, closingBookValue: 420_000 },
    ])
  })

  it('定率法は、改定償却に入ったあとも月割りする', () => {
    expect(
      schedule({ method: 'declining_balance', usefulLife: 10, disposedDate: '2026-06-30' }).at(-1),
    ).toMatchObject({ depreciationAmount: 64_000, closingBookValue: 576_000 })
    expect(
      schedule({ method: 'declining_balance', usefulLife: 10, disposedDate: '2031-06-30' }).at(-1),
    ).toMatchObject({ depreciationAmount: 32_768, closingBookValue: 163_840 })
  })

  it('12月に手放せば満額、償却し終えたあとなら償却は無い', () => {
    expect(
      schedule({ cost: 600_000, usefulLife: 5, disposedDate: '2025-12-31' }).at(-1),
    ).toMatchObject({ months: 12, depreciationAmount: 120_000 })
    const done = terms({ cost: 100_000, usefulLife: 2, disposedDate: '2027-06-30' })
    expect(assetSchedule(done)!.at(-1)!.year).toBe(2025)
    expect(openingBookValueOf(done, assetSchedule(done)!, 2027)).toBe(1)
  })
})

describe('その年のはじめの未償却残高', () => {
  it('使い始める前は取得価額、償却し終えたあとは備忘価額', () => {
    const t = terms({ usefulLife: 2, serviceStart: '2024-07-01' })
    const years = assetSchedule(t)!
    expect([2023, 2024, 2025, 2026, 2030].map((y) => openingBookValueOf(t, years, y))).toEqual([
      1_000_000, 1_000_000, 750_000, 250_000, 1,
    ])
  })
})

describe('私用から事業に回した物', () => {
  // 国税庁 No.2109 の計算例: 木造22年・取得1,000万円・平成22年6月10日取得・令和5年4月1日から事業用。
  it('ゴールデン: 国税庁の計算例（未償却残高6,373,000・令和5年の償却345,000）', () => {
    const bookValue = convertedBookValue({
      acquisitionCost: yen(10_000_000),
      usefulLife: 22,
      acquiredDate: '2010-06-10',
      serviceStart: '2023-04-01',
    })
    expect(bookValue).toBe(6_373_000)
    const [first] = schedule({
      cost: 10_000_000,
      usefulLife: 22,
      serviceStart: '2023-04-01',
      opening: { year: 2023, bookValue },
    })
    expect(first).toMatchObject({
      months: 9,
      openingBookValue: 6_373_000,
      depreciationAmount: 345_000,
      closingBookValue: 6_028_000,
    })
  })

  it('6か月以上の端数は1年、満たなければ捨てる', () => {
    expect(privateUseYears('2010-06-10', '2023-04-01')).toBe(13)
    expect(privateUseYears('2025-01-15', '2025-07-14')).toBe(0)
    expect(privateUseYears('2025-01-15', '2025-07-15')).toBe(1)
    expect(privateUseYears('2025-03-01', '2025-03-01')).toBe(0)
  })

  it('長く使っていても、取得価額の5%は残る', () => {
    expect(
      convertedBookValue({
        acquisitionCost: yen(200_000),
        usefulLife: 4,
        acquiredDate: '2010-01-01',
        serviceStart: '2026-01-01',
      }),
    ).toBe(10_000)
  })
})

describe('均等償却（礼金・権利金など）', () => {
  // 所得税法施行令137条・所得税基本通達50-3。4月に払った30万円を5年（60か月）で。
  it('払った月から、期間の月数で割って償却し、0円まで落とす', () => {
    const years = schedule({
      method: 'equal',
      cost: 300_000,
      serviceStart: '2026-04-01',
      usefulLife: 5,
    })
    expect(years.map((y) => [y.year, y.months, y.depreciationAmount])).toEqual([
      [2026, 9, 45_000],
      [2027, 12, 60_000],
      [2028, 12, 60_000],
      [2029, 12, 60_000],
      [2030, 12, 60_000],
      [2031, 3, 15_000],
    ])
    expect(years.at(-1)!.closingBookValue).toBe(0)
  })

  it('端数は毎年切り上げ、最後の年に残りを入れる。事業割合も掛ける', () => {
    const years = schedule({
      method: 'equal',
      cost: 220_000,
      serviceStart: '2026-01-10',
      usefulLife: 3,
      businessUseRatio: 50,
    })
    expect(amounts(years)).toEqual([73_334, 73_334, 73_332])
    expect(years.map((y) => y.businessAmount)).toEqual([36_667, 36_667, 36_666])
  })

  it('途中で引き継いだ残高から続ける。解約した月で止まる', () => {
    const terms = { method: 'equal', cost: 300_000, serviceStart: '2024-04-01', usefulLife: 5 }
    expect(
      amounts(schedule({ ...terms, opening: { year: 2026, bookValue: yen(195_000) } })),
    ).toEqual([60_000, 60_000, 60_000, 15_000])
    expect(schedule({ ...terms, disposedDate: '2026-06-30' }).at(-1)).toMatchObject({
      year: 2026,
      months: 6,
      depreciationAmount: 30_000,
      closingBookValue: 165_000,
    })
  })

  it('年数が無ければ計算しない', () => {
    expect(assetSchedule(terms({ method: 'equal', usefulLife: null }))).toBeNull()
  })
})

describe('無形固定資産', () => {
  // 所得税法施行令134条1項2号ロ。1,000,000円・5年・2026年4月から → 最後の年は 50,000円。
  it('1円を残さず、0円まで償却する', () => {
    const years = schedule({ usefulLife: 5, serviceStart: '2026-04-01', intangible: true })
    expect(amounts(years)).toEqual([150_000, 200_000, 200_000, 200_000, 200_000, 50_000])
    expect(years.at(-1)!.closingBookValue).toBe(0)
  })
})

describe('選べる償却のしかた', () => {
  const methods = (acquisitionCost: number, over: Partial<AssetFacts> = {}) =>
    DEPRECIATION_METHODS.filter(
      (m) =>
        methodRefusal(m, {
          kind: 'equipment',
          acquisitionCost: yen(acquisitionCost),
          quantity: 1,
          acquiredDate: '2026-05-01',
          privateUse: false,
          minorSpecial: special(0),
          ...over,
        }) === null,
    )

  it('取得価額と取得日で変わる', () => {
    expect(methods(99_999)).toEqual([])
    expect(methods(100_000)).toEqual([
      'straight_line',
      'declining_balance',
      'lump_sum',
      'minor_special',
    ])
    expect(methods(200_000)).toEqual(['straight_line', 'declining_balance', 'minor_special'])
    expect(methods(399_999)).toContain('minor_special')
    expect(methods(400_000)).toEqual(['straight_line', 'declining_balance'])
    expect(methods(350_000, { acquiredDate: '2026-03-31' })).not.toContain('minor_special')
  })

  it('取得日が古ければ、そのころの方法だけ', () => {
    expect(methods(5_000_000, { acquiredDate: '2012-03-31' })).toEqual(['straight_line'])
    expect(methods(5_000_000, { acquiredDate: '2007-03-31' })).toEqual(['old_straight_line'])
  })

  it('礼金・権利金などは均等償却だけ。20万円未満なら、その年の経費', () => {
    expect(methods(300_000, { kind: 'prepaid' })).toEqual(['equal'])
    expect(methods(200_000, { kind: 'prepaid' })).toEqual(['equal'])
    expect(methods(199_999, { kind: 'prepaid' })).toEqual([])
  })

  it('建物とソフトウェアは定額法だけ、開業費は任意償却だけ', () => {
    expect(methods(5_000_000, { kind: 'building' })).toEqual(['straight_line'])
    expect(methods(150_000, { kind: 'intangible' })).toEqual([
      'straight_line',
      'lump_sum',
      'minor_special',
    ])
    expect(methods(80_000, { kind: 'deferred' })).toEqual(['voluntary'])
  })

  it('家で使っていた物には、全額と3年均等を使えない', () => {
    expect(methods(150_000, { privateUse: true })).toEqual(['straight_line', 'declining_balance'])
  })

  it('いくつか買ったら、1つの値段で決める', () => {
    expect(methods(450_000, { quantity: 3 })).toEqual([
      'straight_line',
      'declining_balance',
      'lump_sum',
      'minor_special',
    ])
    expect(methods(158_400, { quantity: 2 })).toEqual([])
    expect(
      methodRefusal('lump_sum', {
        kind: 'equipment',
        acquisitionCost: yen(158_400),
        quantity: 2,
        acquiredDate: '2026-05-01',
        privateUse: false,
        minorSpecial: special(0),
      }),
    ).toMatch(/^1つが79,200円なので固定資産にせず/)
    // 年間の枠は合計で見る
    expect(methods(600_000, { quantity: 2, minorSpecial: special(2_500_000) })).not.toContain(
      'minor_special',
    )
    // 建物の「数量」は面積
    expect(methods(5_000_000, { kind: 'building', quantity: 66 })).toEqual(['straight_line'])
  })

  it('少額特例は、青色申告だけ', () => {
    expect(methods(150_000, { minorSpecial: null })).toEqual([
      'straight_line',
      'declining_balance',
      'lump_sum',
    ])
  })

  it('少額特例は、1年に300万円まで', () => {
    expect(methods(300_000, { minorSpecial: special(2_700_000) })).toContain('minor_special')
    expect(methods(300_001, { minorSpecial: special(2_700_000) })).not.toContain('minor_special')
    expect(
      methodRefusal('minor_special', {
        kind: 'equipment',
        acquisitionCost: yen(350_000),
        quantity: 1,
        acquiredDate: '2026-05-01',
        privateUse: false,
        minorSpecial: special(2_812_000),
      }),
    ).toBe('少額特例は1年に300万円までです（残り188,000円）')
  })

  // 租税特別措置法28条の2。10月に開業した年は 300万円÷12×3。
  it('開業した年の少額特例は、事業をしていた月の分だけ', () => {
    const cap = minorAssetAnnualCap(monthsInBusiness('2026-10-05', 2026))
    expect(cap).toBe(750_000)
    expect(methods(370_000, { minorSpecial: special(380_000, cap) })).toContain('minor_special')
    expect(methods(390_000, { minorSpecial: special(380_000, cap) })).not.toContain('minor_special')
    expect(
      methodRefusal('minor_special', {
        kind: 'equipment',
        acquisitionCost: yen(395_000),
        quantity: 1,
        acquiredDate: '2026-11-01',
        privateUse: false,
        minorSpecial: special(750_000, cap),
      }),
    ).toBe('開業した年の少額特例は、月割りで75万円までです（残り0円）')
    expect(monthsInBusiness('2026-10-05', 2027)).toBe(12)
    expect(monthsInBusiness(null, 2026)).toBe(12)
  })
})
