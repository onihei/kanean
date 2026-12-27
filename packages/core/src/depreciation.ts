import { type Yen, yen, applyRate, rateFraction } from '@kanean/shared'

/**
 * 減価償却（定額法・新定額法）。depreciation-spec §2。
 * - 償却費は取得価額基準（期首帳簿価額基準ではない）。
 * - 初年度は供用月数で月割。
 * - 円未満の端数は切り上げる。確定申告書等作成コーナーが同じ端数処理で計算し直すので、
 *   切り捨てると帳簿と申告書が1円ずれる（§9）。
 * - 最終年は備忘価額1円を残す（無形固定資産は残さず、0円まで）。
 * - 事業利用比率は「必要経費算入額」にのみ効く（未償却残高は全額で減らす）。
 *   按分は家事按分(§6)と同じ規約: 家事分を円未満切捨て、必要経費＝償却費−家事分。
 *   （検算: マツダ2 償却439,919・事業50% → 家事分 floor(219,959.5)=219,959 → 経費220,…=219,960）
 */

/** 償却率の公示表がある耐用年数の範囲（国税庁「減価償却資産の償却率等表」）。 */
const USEFUL_LIFE_RANGE = { min: 2, max: 50 } as const

function assertUsefulLife(years: number): void {
  if (!Number.isInteger(years) || years < USEFUL_LIFE_RANGE.min || years > USEFUL_LIFE_RANGE.max) {
    throw new RangeError(
      `償却率の公示表に無い耐用年数です（${USEFUL_LIFE_RANGE.min}〜${USEFUL_LIFE_RANGE.max}年・got ${years}）`,
    )
  }
}

/**
 * §3 耐用年数 → 定額法償却率（平成19年4月1日以後取得）。
 * 公示値は全年数で「1 ÷ 耐用年数」を小数3桁に**切り上げた**値（2〜50年を公示表と突合済み）。
 */
export function straightLineRate(usefulLifeYears: number): number {
  assertUsefulLife(usefulLifeYears)
  return Math.ceil(1000 / usefulLifeYears) / 1000
}

/** 備忘価額（除却まで残す1円）。 */
export const MEMO_VALUE: Yen = yen(1)

export interface StraightLineYearInput {
  /** 取得価額（償却費の基準）。 */
  acquisitionCost: Yen
  /** 定額法償却率（例: 耐用年数6年 → 0.167）。 */
  rate: number
  /** 期首未償却残高（初年度は取得価額）。 */
  openingBookValue: Yen
  /** 事業利用比率 0..100（%整数。家事按分 business_ratio と統一）。 */
  businessUseRatio: number
  /** 初年度の供用月数 1..12（既定12）。端数日は1月に切上げ済みの値を渡す。 */
  monthsInService?: number
  /** 償却しないで残す額（既定は備忘価額の1円）。 */
  residual?: Yen
}

export interface DepreciationYear {
  /** 本年分償却費（全額）。 */
  depreciationAmount: Yen
  /** 必要経費算入額（按分後）。 */
  businessAmount: Yen
  /** 家事分（経費不算入）。 */
  householdAmount: Yen
  /** 期末未償却残高（全額償却後）。 */
  closingBookValue: Yen
}

/** 定額法・1年分の償却を計算する。 */
export function straightLineYear(input: StraightLineYearInput): DepreciationYear {
  const { acquisitionCost, rate, openingBookValue, businessUseRatio } = input
  const months = input.monthsInService ?? 12
  if (months < 1 || months > 12) {
    throw new RangeError(`monthsInService は 1..12（got ${months}）`)
  }
  if (!Number.isInteger(businessUseRatio) || businessUseRatio < 0 || businessUseRatio > 100) {
    throw new RangeError(`businessUseRatio は 0..100 の整数（got ${businessUseRatio}）`)
  }

  // 取得価額×償却率×月数/12（例: マツダ2 初年度 1,508,300×0.5×5/12=314,229.17 → 314,230）。
  // 率は整数分数（例 0.143 → 143/1000）に直して計算する。float のまま掛けると、二進で表せない率で1円ずれる。
  const { num, den } = rateFraction(rate)
  const raw = applyRate(acquisitionCost, num * months, den * 12, 'ceil')

  // 備忘価額を割らないよう上限。最終年は openingBookValue−1 まで（§2.3）。
  const maxDeductible = Math.max(0, openingBookValue - (input.residual ?? MEMO_VALUE))
  return splitYear(openingBookValue, Math.min(raw, maxDeductible), businessUseRatio)
}

/** 旧定額法の償却率（耐用年数省令 別表第七。耐用年数2年〜100年、1/1000 が単位）。 */
const OLD_STRAIGHT_LINE_RATES = [
  500, 333, 250, 200, 166, 142, 125, 111, 100, 90, 83, 76, 71, 66, 62, 58, 55, 52, 50, 48, 46, 44,
  42, 40, 39, 37, 36, 35, 34, 33, 32, 31, 30, 29, 28, 27, 27, 26, 25, 25, 24, 24, 23, 23, 22, 22,
  21, 21, 20, 20, 20, 19, 19, 19, 18, 18, 18, 17, 17, 17, 17, 16, 16, 16, 16, 15, 15, 15, 15, 14,
  14, 14, 14, 14, 14, 13, 13, 13, 13, 13, 13, 12, 12, 12, 12, 12, 12, 12, 12, 11, 11, 11, 11, 11,
  11, 11, 11, 11, 10,
]

export function oldStraightLineRate(usefulLife: number): number {
  const rate = OLD_STRAIGHT_LINE_RATES[usefulLife - 2]
  if (rate === undefined)
    throw new RangeError(`旧定額法の償却率の表に無い耐用年数です（got ${usefulLife}）`)
  return rate / 1000
}

/** 旧定額法で償却できるのは取得価額の95%（切上げ）まで。残りの5%は、翌年から5年で均等に償却する。 */
export const oldResidual = (acquisitionCost: Yen): Yen =>
  applyRate(acquisitionCost, 5, 100, 'floor')

/** 旧定額法・1年分（平成19年3月31日以前に取得した資産。depreciation-spec §2.6）。 */
export function oldStraightLineYear({
  acquisitionCost,
  rate,
  openingBookValue,
  businessUseRatio,
  monthsInService,
}: StraightLineYearInput & { monthsInService: number }): DepreciationYear {
  const residual = oldResidual(acquisitionCost)
  if (openingBookValue <= residual) {
    return splitYear(
      openingBookValue,
      Math.min(Math.ceil(((residual - 1) * monthsInService) / 60), openingBookValue - 1),
      businessUseRatio,
    )
  }
  const { num, den } = rateFraction(rate)
  const full = applyRate(acquisitionCost, 9 * num * monthsInService, 10 * den * 12, 'ceil')
  return splitYear(openingBookValue, Math.min(full, openingBookValue - residual), businessUseRatio)
}

/**
 * 償却費を事業分と家事分に分ける。家事按分（§6）と同じく、家事分を円未満切捨てにして残りを経費にする。
 * 整数 (100 − 事業%)/100 で計算し、桁落ちを避ける（1 − 0.8 = 0.199… の1円ズレ）。
 */
export function splitYear(
  opening: Yen,
  depreciation: number,
  businessUseRatio: number,
): DepreciationYear {
  const depreciationAmount = yen(depreciation)
  const householdAmount = applyRate(depreciationAmount, 100 - businessUseRatio, 100, 'floor')
  return {
    depreciationAmount,
    householdAmount,
    businessAmount: yen(depreciationAmount - householdAmount),
    closingBookValue: yen(opening - depreciationAmount),
  }
}

/**
 * 定率法（200%定率法）— depreciation-spec §4。対象: 2012/4/1 以後取得。
 * - 通常年: 償却費 = 期首帳簿価額 × 定率法償却率（取得価額基準ではなく**残高基準**）。
 * - 調整前償却額（期首帳簿価額×償却率）が **償却保証額（取得価額×保証率）** を下回った
 *   年以降は、その年の期首帳簿価額を **改定取得価額** として固定し、以後
 *   `改定取得価額 × 改定償却率` を毎年均等に償却する（1円まで）。
 * - 初年度の月割・事業利用比率の按分・備忘1円の扱いは定額法と同じ（§2.2〜2.4・§9）。
 *
 * 償却率・改定償却率・保証率は耐用年数別の外部データ（§3/§4・国税庁別表第十）。
 * ⚠️ legalRisk:high（税制改正で変わりうる。税理士サインオフ対象）。
 */
export interface DecliningBalanceRate {
  /** 定率法償却率（2/耐用年数 を小数3桁に丸めた公示値。丸め済み定額法償却率の単純2倍ではない）。 */
  rate: number
  /** 改定償却率（改定取得価額に乗じる。改定不要な耐用年数2年は null）。 */
  revisedRate: number | null
  /** 保証率（償却保証額 = 取得価額 × 保証率。耐用年数2年は null）。 */
  guaranteeRate: number | null
}

/**
 * §4 定率法（200%定率法・平成24年4月1日以後取得）の償却率等表（耐用年数2〜50年）。
 * 出典: 国税庁「減価償却資産の償却率等表」別表第十。**税理士サインオフ対象（legalRisk:high）。**
 * 耐用年数2年は償却率1.000で初年度に備忘1円まで償却するため改定償却率・保証率を持たない。
 */
export const DECLINING_BALANCE_RATES: Readonly<Record<number, DecliningBalanceRate>> = {
  2: { rate: 1.0, revisedRate: null, guaranteeRate: null },
  3: { rate: 0.667, revisedRate: 1.0, guaranteeRate: 0.11089 },
  4: { rate: 0.5, revisedRate: 1.0, guaranteeRate: 0.12499 },
  5: { rate: 0.4, revisedRate: 0.5, guaranteeRate: 0.108 },
  6: { rate: 0.333, revisedRate: 0.334, guaranteeRate: 0.09911 },
  7: { rate: 0.286, revisedRate: 0.334, guaranteeRate: 0.0868 },
  8: { rate: 0.25, revisedRate: 0.334, guaranteeRate: 0.07909 },
  9: { rate: 0.222, revisedRate: 0.25, guaranteeRate: 0.07126 },
  10: { rate: 0.2, revisedRate: 0.25, guaranteeRate: 0.06552 },
  11: { rate: 0.182, revisedRate: 0.2, guaranteeRate: 0.05992 },
  12: { rate: 0.167, revisedRate: 0.2, guaranteeRate: 0.05566 },
  13: { rate: 0.154, revisedRate: 0.167, guaranteeRate: 0.0518 },
  14: { rate: 0.143, revisedRate: 0.167, guaranteeRate: 0.04854 },
  15: { rate: 0.133, revisedRate: 0.143, guaranteeRate: 0.04565 },
  16: { rate: 0.125, revisedRate: 0.143, guaranteeRate: 0.04294 },
  17: { rate: 0.118, revisedRate: 0.125, guaranteeRate: 0.04038 },
  18: { rate: 0.111, revisedRate: 0.112, guaranteeRate: 0.03884 },
  19: { rate: 0.105, revisedRate: 0.112, guaranteeRate: 0.03693 },
  20: { rate: 0.1, revisedRate: 0.112, guaranteeRate: 0.03486 },
  21: { rate: 0.095, revisedRate: 0.1, guaranteeRate: 0.03335 },
  22: { rate: 0.091, revisedRate: 0.1, guaranteeRate: 0.03182 },
  23: { rate: 0.087, revisedRate: 0.091, guaranteeRate: 0.03052 },
  24: { rate: 0.083, revisedRate: 0.084, guaranteeRate: 0.02969 },
  25: { rate: 0.08, revisedRate: 0.084, guaranteeRate: 0.02841 },
  26: { rate: 0.077, revisedRate: 0.084, guaranteeRate: 0.02716 },
  27: { rate: 0.074, revisedRate: 0.077, guaranteeRate: 0.02624 },
  28: { rate: 0.071, revisedRate: 0.072, guaranteeRate: 0.02568 },
  29: { rate: 0.069, revisedRate: 0.072, guaranteeRate: 0.02463 },
  30: { rate: 0.067, revisedRate: 0.072, guaranteeRate: 0.02366 },
  31: { rate: 0.065, revisedRate: 0.067, guaranteeRate: 0.02286 },
  32: { rate: 0.063, revisedRate: 0.067, guaranteeRate: 0.02216 },
  33: { rate: 0.061, revisedRate: 0.063, guaranteeRate: 0.02161 },
  34: { rate: 0.059, revisedRate: 0.063, guaranteeRate: 0.02097 },
  35: { rate: 0.057, revisedRate: 0.059, guaranteeRate: 0.02051 },
  36: { rate: 0.056, revisedRate: 0.059, guaranteeRate: 0.01974 },
  37: { rate: 0.054, revisedRate: 0.056, guaranteeRate: 0.0195 },
  38: { rate: 0.053, revisedRate: 0.056, guaranteeRate: 0.01882 },
  39: { rate: 0.051, revisedRate: 0.053, guaranteeRate: 0.0186 },
  40: { rate: 0.05, revisedRate: 0.053, guaranteeRate: 0.01791 },
  41: { rate: 0.049, revisedRate: 0.05, guaranteeRate: 0.01741 },
  42: { rate: 0.048, revisedRate: 0.05, guaranteeRate: 0.01694 },
  43: { rate: 0.047, revisedRate: 0.048, guaranteeRate: 0.01664 },
  44: { rate: 0.045, revisedRate: 0.046, guaranteeRate: 0.01664 },
  45: { rate: 0.044, revisedRate: 0.046, guaranteeRate: 0.01634 },
  46: { rate: 0.043, revisedRate: 0.044, guaranteeRate: 0.01601 },
  47: { rate: 0.043, revisedRate: 0.044, guaranteeRate: 0.01532 },
  48: { rate: 0.042, revisedRate: 0.044, guaranteeRate: 0.01499 },
  49: { rate: 0.041, revisedRate: 0.042, guaranteeRate: 0.01475 },
  50: { rate: 0.04, revisedRate: 0.042, guaranteeRate: 0.0144 },
}

/** 耐用年数 → 定率法の償却率/改定償却率/保証率。 */
export function decliningBalanceRate(usefulLifeYears: number): DecliningBalanceRate {
  assertUsefulLife(usefulLifeYears)
  return DECLINING_BALANCE_RATES[usefulLifeYears]
}

export interface DecliningBalanceYearInput {
  /** 取得価額（償却保証額の基準）。 */
  acquisitionCost: Yen
  /** 定率法償却率。 */
  rate: number
  /** 改定償却率（保証率なし＝改定に入らない耐用年数では null 可）。 */
  revisedRate: number | null
  /** 保証率（null なら償却保証額0＝改定フェーズに入らない）。 */
  guaranteeRate: number | null
  /** 期首未償却残高（初年度は取得価額）。 */
  openingBookValue: Yen
  /** 事業利用比率 0..100（%整数）。 */
  businessUseRatio: number
  /** 初年度の供用月数 1..12（既定12）。端数日は1月に切上げ済みの値を渡す。 */
  monthsInService?: number
  /**
   * 既に改定償却フェーズに入っている場合の改定取得価額（突入年の期首帳簿価額で固定）。
   * 通常フェーズなら null。前年の計算から引き継ぐ。
   */
  revisedBase?: Yen | null
}

export interface DecliningBalanceYear extends DepreciationYear {
  /** 翌年へ引き継ぐ改定取得価額（通常フェーズなら null）。 */
  revisedBase: Yen | null
}

/** 定率法・1年分の償却を計算する（改定取得価額への切替判定を含む）。 */
export function decliningBalanceYear(input: DecliningBalanceYearInput): DecliningBalanceYear {
  const { acquisitionCost, rate, revisedRate, guaranteeRate, openingBookValue, businessUseRatio } =
    input
  const months = input.monthsInService ?? 12
  if (months < 1 || months > 12) {
    throw new RangeError(`monthsInService は 1..12（got ${months}）`)
  }
  if (!Number.isInteger(businessUseRatio) || businessUseRatio < 0 || businessUseRatio > 100) {
    throw new RangeError(`businessUseRatio は 0..100 の整数（got ${businessUseRatio}）`)
  }

  // 率は整数分数に直して計算し、端数は切り上げる（§9）。
  const portion = (base: Yen, r: { num: number; den: number }): number =>
    applyRate(base, r.num * months, r.den * 12, 'ceil')
  const rateFrac = rateFraction(rate)
  const revisedFrac = rateFraction(revisedRate ?? 0)

  let revisedBase = input.revisedBase ?? null
  let limit: number
  if (revisedBase != null) {
    // 既に改定フェーズ: 改定取得価額 × 改定償却率（以後均等。除却年度の期中は月割）。
    limit = portion(revisedBase, revisedFrac)
  } else {
    // 改定フェーズ判定: 調整前償却額（期首×償却率） < 償却保証額（取得価額×保証率）。
    // float 同士の比較は境界年で揺れうるため、分母を払った整数比較を BigInt で正確に行う。
    //   期首×(rn/rd) < 取得×(gn/gd)  ⇔  期首×rn×gd < 取得×gn×rd
    let enterRevised = false
    if (guaranteeRate != null) {
      const g = rateFraction(guaranteeRate)
      enterRevised =
        BigInt(openingBookValue) * BigInt(rateFrac.num) * BigInt(g.den) <
        BigInt(acquisitionCost) * BigInt(g.num) * BigInt(rateFrac.den)
    }
    if (!enterRevised) {
      // 通常フェーズ。初年度は供用月数で月割。
      limit = portion(openingBookValue, rateFrac)
    } else {
      // 改定フェーズ突入: この年の期首帳簿価額を改定取得価額として固定（除却年度の期中は月割）。
      revisedBase = openingBookValue
      limit = portion(revisedBase, revisedFrac)
    }
  }

  // 備忘1円を割らないよう上限（最終年は openingBookValue−1 まで。§2.3）。
  const maxDeductible = Math.max(0, openingBookValue - 1)
  return {
    ...splitYear(openingBookValue, Math.min(limit, maxDeductible), businessUseRatio),
    revisedBase,
  }
}

/**
 * 中古資産の簡便法による見積耐用年数（耐用年数省令 §3・国税庁 No.5404）。depreciation-spec §3.1。
 * - 法定耐用年数の全部を経過: 法定耐用年数 × 20%
 * - 一部を経過: （法定耐用年数 − 経過年数）＋ 経過年数 × 20%
 * - 1年未満の端数は切捨て、2年未満は2年。経過は月数で計算してから年に換算する。
 *
 * 浮動小数点を避けるため「×0.2 = ÷5」を用いて月数×5（=fiveMonths）の整数で計算し、最後に
 * floor(fiveMonths / 60) で年に換算する（60 = 12ヶ月 × 5）。
 * 例: 法定6年(72月)・経過46月 → (72−46)+46×0.2 = 35.2月 → 2.93年 → 切捨て2年（マツダ2 相当）。
 * ⚠️ legalRisk:high（中古資産の耐用年数算定は税理士サインオフ対象）。
 */
export function usedAssetUsefulLife(legalUsefulLifeYears: number, elapsedMonths: number): number {
  if (!Number.isInteger(legalUsefulLifeYears) || legalUsefulLifeYears < 1) {
    throw new RangeError(`法定耐用年数は1以上の整数（got ${legalUsefulLifeYears}）`)
  }
  if (!Number.isInteger(elapsedMonths) || elapsedMonths < 0) {
    throw new RangeError(`経過月数は0以上の整数（got ${elapsedMonths}）`)
  }
  const legalMonths = legalUsefulLifeYears * 12
  // 見積月数 × 5（整数）。全部経過は 法定月数×0.2×5 = 法定月数。
  const fiveMonths =
    elapsedMonths >= legalMonths ? legalMonths : 5 * (legalMonths - elapsedMonths) + elapsedMonths
  const years = Math.floor(fiveMonths / 60) // ÷12（年換算）かつ ÷5（×0.2の戻し）で 1年未満切捨て
  return Math.max(2, years) // 2年未満は2年
}

/**
 * 「ロ 償却の基礎になる金額」（青色決算書3ページ 減価償却の計算・issue #113 = A8）。
 * - 定額法・一括償却・少額特例: 取得価額
 * - 定率法（旧含む）: 期首未償却残高
 * - 旧定額法: 取得価額の 90%（平成19年3月31日以前取得の税法規約。端数は切上げ）
 * 税法規約なので PDF 描画層ではなくここ（core）に置く。未知の方法は定額系に倒す
 * （台帳表示のみ対応の方法が増えても様式が空欄にならないための安全側）。
 */
export function depreciationBasis(
  method: string,
  acquisitionCost: Yen,
  openingBookValue: Yen,
): Yen {
  switch (method) {
    case 'declining_balance':
    case 'old_declining_balance':
      return openingBookValue
    case 'old_straight_line':
      return applyRate(acquisitionCost, 9, 10, 'ceil')
    default:
      return acquisitionCost
  }
}

const yearOf = (iso: string): number => Number(iso.slice(0, 4))
const monthOf = (iso: string): number => Number(iso.slice(5, 7))

/** 対象年のうち償却した月数（供用開始月・除却月を含めて数える）。 */
export function depreciationMonthsInYear(
  serviceStart: string | null,
  disposedDate: string | null,
  year: number,
): number {
  const from = serviceStart != null && yearOf(serviceStart) === year ? monthOf(serviceStart) : 1
  const to = disposedDate != null && yearOf(disposedDate) === year ? monthOf(disposedDate) : 12
  return Math.max(1, to - from + 1)
}

/** 定額法・定率法の解決済みの償却率。 */
export interface ResolvedRates {
  rate: number
  revisedRate?: number | null
  guaranteeRate?: number | null
}

export interface DepreciationFormInput {
  method: string
  acquisitionCost: Yen
  /** 期首未償却残高。 */
  openingBookValue: Yen
  /** 償却率（定額法・定率法以外、または率を決められないときは null）。 */
  rates: ResolvedRates | null
  /** 事業供用開始日（YYYY-MM-DD）。 */
  serviceStart: string | null
  /** 除却・売却日（YYYY-MM-DD）。 */
  disposedDate: string | null
  /** 対象年（西暦）。 */
  year: number
}

/** 青色申告決算書「減価償却費の計算」の1行のうち、台帳の値から決まる欄。 */
export interface DepreciationFormColumns {
  /** ロ 償却の基礎になる金額。 */
  basis: Yen
  /** ハ 償却率又は改定償却率（様式に書く文字。率を使わない方法は空）。 */
  rateText: string
  /** ニ 本年中の償却期間（月数）。月割りをしない方法（一括償却・少額特例・任意償却）は null。 */
  months: number | null
  /** イの下段 償却保証額（定率法だけ）。 */
  guaranteeAmount: Yen | null
  /** 摘要に書く、償却の段階。 */
  stage: '改定償却' | '均等償却' | null
}

/**
 * 決算書3ページ「減価償却費の計算」のロ・ハ・ニ欄と償却保証額。
 * 書き方は国税庁「青色申告の決算の手引き」に従う（一括償却は「1/3」、改定償却に入った年分は
 * ロ＝改定取得価額・ハ＝改定償却率、旧定額法で95%まで償却した翌年からはロ＝取得価額の5%）。
 */
export function depreciationFormColumns(input: DepreciationFormInput): DepreciationFormColumns {
  const { method, acquisitionCost, openingBookValue, rates, serviceStart, disposedDate, year } =
    input
  const months = depreciationMonthsInYear(serviceStart, disposedDate, year)
  const plain: DepreciationFormColumns = {
    basis: depreciationBasis(method, acquisitionCost, openingBookValue),
    rateText: rates ? rates.rate.toFixed(3) : '',
    months,
    guaranteeAmount: null,
    stage: null,
  }
  if (method === 'lump_sum') return { ...plain, rateText: '1/3', months: null }
  if (method === 'minor_special' || method === 'voluntary')
    return { ...plain, rateText: '', months: null }
  if (method === 'equal') return { ...plain, rateText: '' }
  if (method === 'old_straight_line' && openingBookValue <= oldResidual(acquisitionCost)) {
    return { ...plain, basis: oldResidual(acquisitionCost), rateText: '', stage: '均等償却' }
  }
  if (method !== 'declining_balance' || rates?.guaranteeRate == null || rates.revisedRate == null)
    return plain

  const g = rateFraction(rates.guaranteeRate)
  const withGuarantee = {
    ...plain,
    guaranteeAmount: applyRate(acquisitionCost, g.num, g.den, 'ceil'),
  }
  if (serviceStart == null) return withGuarantee

  // 改定取得価額は「初めて償却保証額を下回った年の期首残高」なので、供用初年からたどって求める。
  let opening = acquisitionCost
  let revisedBase: Yen | null = null
  for (let y = yearOf(serviceStart); y <= year && opening > MEMO_VALUE; y++) {
    const r = decliningBalanceYear({
      acquisitionCost,
      rate: rates.rate,
      revisedRate: rates.revisedRate,
      guaranteeRate: rates.guaranteeRate,
      openingBookValue: opening,
      businessUseRatio: 100,
      monthsInService: depreciationMonthsInYear(serviceStart, null, y),
      revisedBase,
    })
    revisedBase = r.revisedBase
    opening = r.closingBookValue
  }
  if (revisedBase == null) return withGuarantee
  return {
    ...withGuarantee,
    basis: revisedBase,
    rateText: rates.revisedRate.toFixed(3),
    stage: '改定償却',
  }
}
