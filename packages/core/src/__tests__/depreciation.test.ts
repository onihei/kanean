import { describe, it, expect } from 'vitest'
import { yen } from '@kanean/shared'
import {
  depreciationBasis,
  depreciationFormColumns,
  depreciationMonthsInYear,
  straightLineYear,
  straightLineRate,
  decliningBalanceRate,
  decliningBalanceYear,
  oldResidual,
  usedAssetUsefulLife,
  DECLINING_BALANCE_RATES,
} from '../depreciation.js'

describe('straightLineRate (§3 償却率表)', () => {
  it('returns rates by useful life', () => {
    expect(straightLineRate(6)).toBe(0.167) // 普通自動車
    expect(straightLineRate(4)).toBe(0.25) // PC・軽自動車
  })
  it('公示表の値と一致する（端数のある年数・長い耐用年数）', () => {
    // 国税庁「減価償却資産の償却率等表」より抜き書き。
    const published = {
      2: 0.5,
      3: 0.334,
      9: 0.112,
      13: 0.077,
      15: 0.067,
      17: 0.059,
      22: 0.046,
      24: 0.042,
      34: 0.03,
      38: 0.027,
      47: 0.022,
      50: 0.02,
    }
    for (const [life, rate] of Object.entries(published))
      expect(straightLineRate(Number(life)), `${life}年`).toBe(rate)
  })
  it('公示表に無い耐用年数は RangeError', () => {
    for (const life of [0, 1, 51, 2.5]) expect(() => straightLineRate(life)).toThrow(RangeError)
  })
})

describe('straightLineYear — ゴールデン: 参照データ マツダ2（事業50%・最終年）', () => {
  // depreciation-spec §2.5。期首439,920 → 償却439,919 / 経費219,960 / 残高1。
  // 取得価額は実データ 1,508,300。最終年は「取得価額×償却率 ≧ 期首残高−1」で発火し、
  // 償却額は期首残高439,920が支配的（rate は ≧0.292 なら結果不変。耐用年数は確認待ち）。
  const result = straightLineYear({
    acquisitionCost: yen(1_508_300),
    rate: 0.334,
    openingBookValue: yen(439_920),
    businessUseRatio: 50,
  })

  it('本年分償却費（全額）= 439,919（備忘1円を残す）', () => {
    expect(result.depreciationAmount).toBe(439_919)
  })
  it('必要経費算入額 = 219,960（家事分を切捨て、経費＝残り）', () => {
    expect(result.businessAmount).toBe(219_960)
  })
  it('家事分 = 219,959', () => {
    expect(result.householdAmount).toBe(219_959)
  })
  it('期末未償却残高 = 1（備忘価額）', () => {
    expect(result.closingBookValue).toBe(1)
  })
})

describe('straightLineYear — ゴールデン: マツダ2 初年度（中古2年・5ヶ月・事業50%）', () => {
  // 実データ: 取得1,508,300 / 償却率0.5 / 供用5ヶ月 → 償却314,230・経費157,115・残高1,194,070。
  // 月割は円未満切上げ（floor だと314,229で1円ずれる）。
  const first = straightLineYear({
    acquisitionCost: yen(1_508_300),
    rate: 0.5,
    openingBookValue: yen(1_508_300),
    businessUseRatio: 50,
    monthsInService: 5,
  })
  it('本年分償却費 = 314,230（月割・切上げ）', () => {
    expect(first.depreciationAmount).toBe(314_230)
  })
  it('必要経費算入額 = 157,115', () => {
    expect(first.businessAmount).toBe(157_115)
  })
  it('期末未償却残高 = 1,194,070', () => {
    expect(first.closingBookValue).toBe(1_194_070)
  })
})

describe('straightLineYear — 初年度の月割（§2.2）', () => {
  it('7月供用・暦年 → 6/12 で按分', () => {
    // 取得価額 600,000 × 0.2 × 6/12 = 60,000
    const r = straightLineYear({
      acquisitionCost: yen(600_000),
      rate: 0.2,
      openingBookValue: yen(600_000),
      businessUseRatio: 100,
      monthsInService: 6,
    })
    expect(r.depreciationAmount).toBe(60_000)
    expect(r.businessAmount).toBe(60_000) // 事業100%
    expect(r.closingBookValue).toBe(540_000)
  })
})

describe('decliningBalanceRate (§4 200%定率法 償却率表・国税庁別表第十)', () => {
  it('耐用年数別に 償却率/改定償却率/保証率 を返す', () => {
    // 国税庁タックスアンサー No.2106 の公示値（10年）。
    expect(decliningBalanceRate(10)).toEqual({
      rate: 0.2,
      revisedRate: 0.25,
      guaranteeRate: 0.06552,
    })
    expect(decliningBalanceRate(6)).toEqual({
      rate: 0.333,
      revisedRate: 0.334,
      guaranteeRate: 0.09911,
    })
    // 償却率は 2/耐用年数 を小数3桁に丸めた値（内部整合）。
    expect(decliningBalanceRate(4).rate).toBe(0.5)
    expect(decliningBalanceRate(8).rate).toBe(0.25)
  })
  it('耐用年数2年は改定償却率・保証率を持たない（償却率1.000）', () => {
    expect(decliningBalanceRate(2)).toEqual({ rate: 1.0, revisedRate: null, guaranteeRate: null })
  })
  it('未収載の耐用年数は RangeError', () => {
    expect(() => decliningBalanceRate(51)).toThrow(RangeError)
  })
  it('表は 2〜50年を網羅し 償却率＝2/n を小数3桁に丸めた値に一致', () => {
    for (let n = 2; n <= 50; n++) {
      const r = DECLINING_BALANCE_RATES[n]
      expect(r, `耐用年数${n}`).toBeDefined()
      expect(r.rate, `耐用年数${n}の償却率`).toBe(Math.round((2 / n) * 1000) / 1000)
    }
  })
})

describe('decliningBalanceYear — 初年度の月割（§2.2・円未満切上げ）', () => {
  it('取得100万・耐用10年・供用5ヶ月 → 200,000×5/12=83,333.33 → 83,334（切上げ）', () => {
    const y = decliningBalanceYear({
      acquisitionCost: yen(1_000_000),
      rate: 0.2,
      revisedRate: 0.25,
      guaranteeRate: 0.06552,
      openingBookValue: yen(1_000_000),
      businessUseRatio: 100,
      monthsInService: 5,
    })
    expect(y.depreciationAmount).toBe(83_334)
    expect(y.closingBookValue).toBe(916_666)
    expect(y.revisedBase).toBeNull() // 初年度は通常フェーズ
  })
})

describe('decliningBalanceYear — 事業利用比率の按分（家事分切捨て・経費＝残り）', () => {
  it('償却費200,000・事業50% → 家事100,000 / 経費100,000（残高は全額で減る）', () => {
    const y = decliningBalanceYear({
      acquisitionCost: yen(1_000_000),
      rate: 0.2,
      revisedRate: 0.25,
      guaranteeRate: 0.06552,
      openingBookValue: yen(1_000_000),
      businessUseRatio: 50,
    })
    expect(y.depreciationAmount).toBe(200_000)
    expect(y.householdAmount).toBe(100_000)
    expect(y.businessAmount).toBe(100_000)
    expect(y.closingBookValue).toBe(800_000)
  })
})

describe('usedAssetUsefulLife — 中古資産の簡便法（耐用年数省令§3・No.5404）', () => {
  it('一部経過: 法定6年(72月)・経過46月 → (72−46)+46×0.2=35.2月 → 2年（マツダ2 相当）', () => {
    expect(usedAssetUsefulLife(6, 46)).toBe(2)
  })
  it('一部経過: 法定10年・経過4年(48月) → 81.6月=6.8年 → 6年（切捨て）', () => {
    expect(usedAssetUsefulLife(10, 48)).toBe(6)
  })
  it('全部経過（経過≧法定）: 法定6年 → 72×0.2=14.4月=1.2年 → 最低2年', () => {
    expect(usedAssetUsefulLife(6, 72)).toBe(2)
    expect(usedAssetUsefulLife(6, 120)).toBe(2) // 大幅超過でも最低2年
  })
  it('全部経過: 法定15年 → 36月=3年', () => {
    expect(usedAssetUsefulLife(15, 180)).toBe(3) // 180×0.2=36月=3年
  })
  it('経過0ヶ月（実質新品）は法定耐用年数を維持', () => {
    expect(usedAssetUsefulLife(6, 0)).toBe(6) // (72−0)+0 = 72月 = 6年
    expect(usedAssetUsefulLife(10, 0)).toBe(10)
  })
  it('結果が1年でも最低2年に切上げ', () => {
    expect(usedAssetUsefulLife(2, 24)).toBe(2) // 24×0.2=4.8月→0年→最低2
  })
  it('入力バリデーション（法定≥1整数・経過≥0整数）', () => {
    expect(() => usedAssetUsefulLife(0, 12)).toThrow(RangeError)
    expect(() => usedAssetUsefulLife(6.5, 12)).toThrow(RangeError)
    expect(() => usedAssetUsefulLife(6, -1)).toThrow(RangeError)
    expect(() => usedAssetUsefulLife(6, 12.5)).toThrow(RangeError)
  })
})

describe('償却率の整数分数化（float 乗算の1円ズレ回帰）', () => {
  // 公示の率は二進で表せないものが多く、float のまま掛けて切り上げると、割り切れる額でも1円多くなる。
  const full = (cost: number, rate: number, monthsInService = 12) =>
    straightLineYear({
      acquisitionCost: yen(cost),
      rate,
      openingBookValue: yen(cost),
      businessUseRatio: 100,
      monthsInService,
    }).depreciationAmount

  it('定額法: 3,000×0.334 = 1,002 ちょうど（float なら 1,003）', () => {
    expect(Math.ceil(3_000 * 0.334)).toBe(1_003)
    expect(full(3_000, 0.334)).toBe(1_002)
  })
  it('定額法の月割: 100,800×0.334×5/12 = 14,028 ちょうど（float なら 14,029）', () => {
    expect(full(100_800, 0.334, 5)).toBe(14_028)
  })
  it('定率法: 3,000×0.167（耐用12年）= 501 ちょうど（float なら 502）', () => {
    const y = decliningBalanceYear({
      acquisitionCost: yen(3_000),
      rate: 0.167,
      revisedRate: 0.2,
      guaranteeRate: 0.05566,
      openingBookValue: yen(3_000),
      businessUseRatio: 100,
    })
    expect(Math.ceil(3_000 * 0.167)).toBe(502)
    expect(y.depreciationAmount).toBe(501)
  })
  it('保証額の境界（調整前償却額 == 償却保証額）は通常フェーズ（BigInt の正確比較）', () => {
    // 期首2,700×0.4 = 1,080 = 取得10,000×0.108。十進では等しい＝「下回らない」ので通常フェーズ。
    // float 同士の比較は両辺の誤差次第で揺れうるため、分母を払った整数比較で固定する。
    const y = decliningBalanceYear({
      acquisitionCost: yen(10_000),
      rate: 0.4,
      revisedRate: 0.5,
      guaranteeRate: 0.108,
      openingBookValue: yen(2_700),
      businessUseRatio: 100,
    })
    expect(y.revisedBase).toBeNull() // 改定フェーズに入らない
    expect(y.depreciationAmount).toBe(1_080)
  })
})

describe('depreciationBasis — ロ償却の基礎になる金額（issue #113）', () => {
  it('定額系＝取得価額 / 定率系＝期首未償却残高', () => {
    expect(depreciationBasis('straight_line', yen(1_000_000), yen(600_000))).toBe(1_000_000)
    expect(depreciationBasis('lump_sum', yen(150_000), yen(100_000))).toBe(150_000)
    expect(depreciationBasis('minor_special', yen(90_000), yen(0))).toBe(90_000)
    expect(depreciationBasis('declining_balance', yen(1_000_000), yen(600_000))).toBe(600_000)
    expect(depreciationBasis('old_declining_balance', yen(1_000_000), yen(600_000))).toBe(600_000)
  })

  it('旧定額法＝取得価額の90%（円未満切上げ）', () => {
    expect(depreciationBasis('old_straight_line', yen(1_000_000), yen(0))).toBe(900_000)
    expect(depreciationBasis('old_straight_line', yen(999_999), yen(0))).toBe(900_000) // 899,999.1
  })

  it('未知の方法は取得価額に倒す（様式を空欄にしない安全側）', () => {
    expect(depreciationBasis('future_method', yen(500_000), yen(300_000))).toBe(500_000)
  })
})

describe('depreciationFormColumns — 決算書「減価償却費の計算」の欄', () => {
  const base = { acquisitionCost: yen(1_000_000), serviceStart: '2020-01-10', disposedDate: null }

  it('償却期間は日付から数える（最終年に償却費が少なくても12か月）', () => {
    // マツダ2 の最終年: 償却費は残高までしか出ないが、使った期間は12か月。
    const r = depreciationFormColumns({
      method: 'straight_line',
      acquisitionCost: yen(1_508_300),
      openingBookValue: yen(439_920),
      rates: { rate: 0.5 },
      serviceStart: '2024-08-01',
      disposedDate: null,
      year: 2026,
    })
    expect(r).toEqual({
      basis: 1_508_300,
      rateText: '0.500',
      months: 12,
      guaranteeAmount: null,
      stage: null,
    })
    expect(depreciationMonthsInYear('2026-02-14', null, 2026)).toBe(11)
    expect(depreciationMonthsInYear('2024-02-14', '2026-06-20', 2026)).toBe(6)
    expect(depreciationMonthsInYear('2026-03-31', '2026-06-01', 2026)).toBe(4)
  })

  it('定率法は償却保証額を書き、改定償却に入った年から改定取得価額と改定償却率に替わる（No.5410 の例）', () => {
    const rates = decliningBalanceRate(10)
    const at = (year: number, opening: number) =>
      depreciationFormColumns({
        ...base,
        method: 'declining_balance',
        openingBookValue: yen(opening),
        rates,
        year,
      })
    expect(at(2020, 1_000_000)).toEqual({
      basis: 1_000_000,
      rateText: '0.200',
      months: 12,
      guaranteeAmount: 65_520,
      stage: null,
    })
    expect(at(2025, 327_680)).toMatchObject({ basis: 327_680, rateText: '0.200', stage: null })
    expect(at(2026, 262_144)).toMatchObject({
      basis: 262_144,
      rateText: '0.250',
      stage: '改定償却',
    })
    expect(at(2028, 131_072)).toMatchObject({
      basis: 262_144,
      rateText: '0.250',
      stage: '改定償却',
    })
  })

  it('旧定額法は取得価額の90%が基礎。95%まで償却した翌年からは5%を均等に償却する', () => {
    const at = (openingBookValue: number) =>
      depreciationFormColumns({
        ...base,
        method: 'old_straight_line',
        acquisitionCost: yen(10_000_000),
        openingBookValue: yen(openingBookValue),
        rates: { rate: 0.046 },
        serviceStart: '2005-04-01',
        disposedDate: null,
        year: 2026,
      })
    expect(at(995_500)).toMatchObject({ basis: 9_000_000, rateText: '0.046', stage: null })
    expect(at(500_000)).toMatchObject({ basis: 500_000, rateText: '', stage: '均等償却' })
  })

  it('円未満の端数は切り上げる（確定申告書等作成コーナーと同じ）', () => {
    // 国税庁の手引きにある帳票の例。505,612×0.04448 = 22,489.6…、97,486×0.250 = 24,371.5（保証額より多いので通常の償却）。
    const rates = { rate: 0.25, revisedRate: 0.334, guaranteeRate: 0.04448 }
    expect(
      depreciationFormColumns({
        ...base,
        method: 'declining_balance',
        acquisitionCost: yen(505_612),
        openingBookValue: yen(505_612),
        rates,
        year: 2020,
      }).guaranteeAmount,
    ).toBe(22_490)
    const late = decliningBalanceYear({
      acquisitionCost: yen(505_612),
      ...rates,
      openingBookValue: yen(97_486),
      businessUseRatio: 100,
    })
    expect(late).toMatchObject({ depreciationAmount: 24_372, revisedBase: null })
    expect(
      straightLineYear({
        acquisitionCost: yen(21_022),
        rate: 0.25,
        openingBookValue: yen(21_022),
        businessUseRatio: 100,
      }).depreciationAmount,
    ).toBe(5_256)
    // 95%相当額 3,333,333×95% = 3,166,666.35 → 3,166,667。残りの5%は 166,666。
    expect(oldResidual(yen(3_333_333))).toBe(166_666)
  })

  it('一括償却は 1/3・少額特例は率も期間も書かない', () => {
    const at = (method: string) =>
      depreciationFormColumns({
        ...base,
        method,
        openingBookValue: yen(0),
        rates: null,
        year: 2020,
      })
    expect(at('lump_sum')).toMatchObject({ basis: 1_000_000, rateText: '1/3', months: null })
    expect(at('minor_special')).toMatchObject({ basis: 1_000_000, rateText: '', months: null })
  })

  it('均等償却（礼金・権利金など）は率を書かず、償却した月数を書く', () => {
    expect(
      depreciationFormColumns({
        ...base,
        method: 'equal',
        serviceStart: '2020-04-01',
        openingBookValue: yen(1_000_000),
        rates: null,
        year: 2020,
      }),
    ).toMatchObject({ basis: 1_000_000, rateText: '', months: 9, stage: null })
  })
})
