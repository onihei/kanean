import { type Yen, yen } from '@kanean/shared'

/**
 * 年分（暦年）で変わる所得税の数値。
 *
 * 個人の会計期間は暦年なので、年分は会計年度の開始日から一意に決まる。
 * 改正が入ったら**ここに行を足す**（計算側に年の分岐を書かない）。
 *
 * ⚠️ legalRisk:high — 税制改正で変わる。出典は国税庁「確定申告の手引き」（各年分）と
 *    財務省の税制改正の解説。確定値とする前に税理士サインオフを経ること。
 */

/** 会計年度の開始日（YYYY-MM-DD）から年分（西暦）を得る。 */
export function taxYearOf(startDate: string): number {
  const year = Number(startDate.slice(0, 4))
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !Number.isInteger(year)) {
    throw new RangeError(`会計年度の開始日が不正です（got ${startDate}）`)
  }
  return year
}

/** [合計所得金額の上限（円・以下）, 控除額]。どの段にも入らなければ 0。 */
type Tier = readonly [upTo: number, amount: number]

export interface YearRow<T> {
  /** この年分から適用する。 */
  from: number
  value: T
}

/** 適用開始年の降順に並べた表から、その年分に効く行を引く。 */
export function forYear<T>(rows: readonly YearRow<T>[], year: number): T {
  const row = rows.find((r) => year >= r.from)
  if (!row) throw new RangeError(`${year}年分の税制データがありません`)
  return row.value
}

function tierAmount(tiers: readonly Tier[], income: number): number {
  return tiers.find(([upTo]) => income <= upTo)?.[1] ?? 0
}

const BASIC_DEDUCTION: readonly YearRow<readonly Tier[]>[] = [
  // 令和10年分〜
  {
    from: 2028,
    value: [
      [1_320_000, 990_000],
      [23_500_000, 620_000],
      [24_000_000, 480_000],
      [24_500_000, 320_000],
      [25_000_000, 160_000],
    ],
  },
  // 令和8・9年分
  {
    from: 2026,
    value: [
      [4_890_000, 1_040_000],
      [6_550_000, 670_000],
      [23_500_000, 620_000],
      [24_000_000, 480_000],
      [24_500_000, 320_000],
      [25_000_000, 160_000],
    ],
  },
  // 令和7年分
  {
    from: 2025,
    value: [
      [1_320_000, 950_000],
      [3_360_000, 880_000],
      [4_890_000, 680_000],
      [6_550_000, 630_000],
      [23_500_000, 580_000],
      [24_000_000, 480_000],
      [24_500_000, 320_000],
      [25_000_000, 160_000],
    ],
  },
  // 令和2〜6年分
  {
    from: 2020,
    value: [
      [24_000_000, 480_000],
      [24_500_000, 320_000],
      [25_000_000, 160_000],
    ],
  },
  // 令和元年分以前（所得制限なし）
  { from: 0, value: [[Number.POSITIVE_INFINITY, 380_000]] },
]

/** 所得税の基礎控除。合計所得金額から自動で決まる（利用者の入力ではない）。 */
export function basicDeduction(year: number, totalIncome: Yen): Yen {
  return yen(tierAmount(forYear(BASIC_DEDUCTION, year), totalIncome))
}

const RESIDENT_BASIC_DEDUCTION: readonly YearRow<readonly Tier[]>[] = [
  {
    from: 2020,
    value: [
      [24_000_000, 430_000],
      [24_500_000, 290_000],
      [25_000_000, 150_000],
    ],
  },
  { from: 0, value: [[Number.POSITIVE_INFINITY, 330_000]] },
]

/** 住民税の基礎控除。`year` は**所得の年分**（課税されるのは翌年度）。 */
export function residentBasicDeduction(year: number, totalIncome: Yen): Yen {
  return yen(tierAmount(forYear(RESIDENT_BASIC_DEDUCTION, year), totalIncome))
}

const DEPENDENT_INCOME_LIMIT: readonly YearRow<number>[] = [
  { from: 2026, value: 620_000 },
  { from: 2025, value: 580_000 },
  { from: 2020, value: 480_000 },
  { from: 0, value: 380_000 },
]

/** 同一生計配偶者・扶養親族と認められる合計所得金額の上限。 */
export function dependentIncomeLimit(year: number): Yen {
  return yen(forYear(DEPENDENT_INCOME_LIMIT, year))
}

const STUDENT_INCOME_LIMIT: readonly YearRow<number>[] = [
  { from: 2026, value: 890_000 },
  { from: 2025, value: 850_000 },
  { from: 2020, value: 750_000 },
  { from: 0, value: 650_000 },
]

/** 勤労学生控除を受けられる本人の合計所得金額の上限。 */
export function studentIncomeLimit(year: number): Yen {
  return yen(forYear(STUDENT_INCOME_LIMIT, year))
}

/** ひとり親控除（令和9年分から38万円）。令和元年分以前は制度が無い。 */
export function singleParentDeduction(year: number): Yen {
  return yen(year >= 2027 ? 380_000 : year >= 2020 ? 350_000 : 0)
}

/** 基準所得税額に上乗せされる税の呼び名（税率は合計 2.1% のまま、令和9年分から内訳が分かれる）。 */
export function surtaxLabel(year: number): string {
  return year >= 2027 ? '復興特別所得税・防衛特別所得税' : '復興特別所得税'
}

/** 青色申告特別控除の区分ごとの上限（複式簿記）。 */
export interface BlueDeductionLimits {
  /** 期限内の e-Tax 提出と、優良な電子帳簿の両方。 */
  eTaxAndBooks: number
  /** 期限内の e-Tax 提出のみ。 */
  eTax: number
  /** 優良な電子帳簿のみ（書面提出）。 */
  books: number
  /** どちらも満たさない（書面提出）。 */
  paper: number
}

const BLUE_DEDUCTION_LIMITS: readonly YearRow<BlueDeductionLimits>[] = [
  // 令和9年分〜: 書面提出は複式簿記でも10万円。e-Tax が65万円、優良な電子帳簿が揃えば75万円。
  { from: 2027, value: { eTaxAndBooks: 750_000, eTax: 650_000, books: 100_000, paper: 100_000 } },
  { from: 2020, value: { eTaxAndBooks: 650_000, eTax: 650_000, books: 650_000, paper: 550_000 } },
  { from: 0, value: { eTaxAndBooks: 650_000, eTax: 650_000, books: 650_000, paper: 650_000 } },
]

export function blueDeductionLimits(year: number): BlueDeductionLimits {
  return forYear(BLUE_DEDUCTION_LIMITS, year)
}

/** その年に事業をしていた月数。開業した年は、開業した月から12月まで（暦のとおりに数え、1か月に満たない月も1か月）。 */
export function monthsInBusiness(openedOn: string | null, year: number): number {
  return openedOn !== null && Number(openedOn.slice(0, 4)) === year
    ? 13 - Number(openedOn.slice(5, 7))
    : 12
}

/** 少額減価償却資産の特例の、1年の合計の上限（300万円）。年の途中で開業した年は、事業をしていた月の分だけ（租税特別措置法28条の2）。 */
export const minorAssetAnnualCap = (monthsOfBusiness: number): Yen =>
  yen((3_000_000 / 12) * monthsOfBusiness)

/**
 * 少額減価償却資産の特例を使える取得価額（この金額**未満**）。取得日で決まる。
 * 令和8年4月1日以後の取得は40万円未満、それより前は30万円未満。
 */
export function minorAssetLimit(acquiredDate: string): Yen {
  return yen(acquiredDate >= '2026-04-01' ? 400_000 : 300_000)
}
