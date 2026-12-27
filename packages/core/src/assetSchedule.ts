import {
  type AssetKind,
  type DepreciationMethod,
  type Yen,
  yen,
  applyRate,
  monthsBetween,
  rateFraction,
} from '@kanean/shared'
import {
  MEMO_VALUE,
  decliningBalanceRate,
  decliningBalanceYear,
  depreciationMonthsInYear,
  oldResidual,
  oldStraightLineRate,
  oldStraightLineYear,
  splitYear,
  straightLineRate,
  straightLineYear,
  type DepreciationYear,
  type ResolvedRates,
} from './depreciation.js'
import { minorAssetAnnualCap, minorAssetLimit } from './taxYear.js'

/**
 * 固定資産1件の、使い始めてから償却が終わるまでの予定（depreciation-spec §2〜§7）。
 * 期末の償却も、除却・売却した年の償却も、画面の試算も、すべてここで計算する。
 */

export interface AssetTerms {
  /** 旧定率法のように計算しない方法も入る。 */
  method: string
  acquisitionCost: Yen
  /** 事業で使い始めた日（YYYY-MM-DD）。 */
  serviceStart: string
  usefulLife: number | null
  /** 公示の表と違う定額法の償却率を使うとき。 */
  rate?: number | null
  /** 事業で使う割合 0..100（%整数）。 */
  businessUseRatio: number
  /** 無形固定資産。1円を残さず、0円まで償却する（所得税法施行令134条）。 */
  intangible?: boolean
  /** この年のはじめ（使い始めた年なら使い始めた日）の未償却残高が分かっているとき。そこから計算を続ける。 */
  opening?: { year: number; bookValue: Yen } | null
  /** 除却・売却した日。 */
  disposedDate?: string | null
  /** 任意償却で決めた、年ごとの償却額。 */
  chosen?: Readonly<Record<string, number>>
  /** 一括償却で、同じ年に使い始めた物のうち、この物より前に数える分の取得価額。 */
  lumpSumBefore?: Yen
}

export interface AssetYear extends DepreciationYear {
  year: number
  /** 償却した月数。 */
  months: number
  /** その年のはじめ（使い始めた年なら使い始めた日）の未償却残高。 */
  openingBookValue: Yen
}

const yearOf = (iso: string): number => Number(iso.slice(0, 4))

/** 耐用年数などから償却率を決める。率を使わない方法・公示の表に無い耐用年数は null。 */
export function resolveRates({
  method,
  usefulLife,
  rate,
}: Pick<AssetTerms, 'method' | 'usefulLife' | 'rate'>): ResolvedRates | null {
  try {
    // 定率法は改定償却率と保証率も要るので、手で決めた率は使わない。
    if (method === 'declining_balance')
      return usefulLife == null ? null : decliningBalanceRate(usefulLife)
    if (method === 'old_straight_line')
      return usefulLife == null ? null : { rate: oldStraightLineRate(usefulLife) }
    if (method !== 'straight_line') return null
    if (rate == null) return usefulLife == null ? null : { rate: straightLineRate(usefulLife) }
    rateFraction(rate) // 公示の率の桁数を超える率は計算に使えない。
    return { rate }
  } catch {
    return null
  }
}

/** 年ごとの償却。償却しない年は入らない。計算できない方法は null。 */
export function assetSchedule(terms: AssetTerms): AssetYear[] | null {
  const start = yearOf(terms.serviceStart)
  const { acquisitionCost: cost } = terms
  switch (terms.method) {
    case 'straight_line':
    case 'old_straight_line':
    case 'declining_balance': {
      const rates = resolveRates(terms)
      return rates && byRate(terms, rates)
    }
    case 'equal':
      return terms.usefulLife ? equalYears(terms, terms.usefulLife) : null
    // 一括償却は月割りも備忘価額も無く、途中で手放しても3年続ける。同じ年の分の合計を3で割って切り上げ、
    // 残りを3年目に償却するので（所得税法施行令139条）、1件ずつの額は合計の端数に合うように分ける。
    case 'lump_sum': {
      const before = terms.lumpSumBefore ?? 0
      const third = Math.ceil((before + cost) / 3) - Math.ceil(before / 3)
      return byAmounts(terms, [
        [start, third],
        [start + 1, third],
        [start + 2, Infinity],
      ])
    }
    case 'minor_special':
      return byAmounts(terms, [[start, Infinity]])
    case 'voluntary':
      return byAmounts(
        terms,
        Object.entries(terms.chosen ?? {}).map(([year, amount]): [number, number] => [
          Number(year),
          amount,
        ]),
      )
    default:
      return null
  }
}

/** 定額法・旧定額法・定率法。 */
function byRate(
  {
    method,
    acquisitionCost,
    serviceStart,
    businessUseRatio,
    intangible = false,
    opening: known,
    disposedDate = null,
  }: AssetTerms,
  rates: ResolvedRates,
): AssetYear[] {
  const residual = intangible ? yen(0) : MEMO_VALUE
  const start = yearOf(serviceStart)
  const first = known?.year ?? start
  const last = disposedDate ? yearOf(disposedDate) : start + 100
  const years: AssetYear[] = []
  let opening = acquisitionCost
  let revisedBase: Yen | null = null
  // 引き継いだ年より前もたどる。定率法で改定償却に入ったあとは、入った年の残高が基準になるため。
  for (let year = start; year <= last; year++) {
    if (year === known?.year) opening = known.bookValue
    if (year >= first && opening <= residual) break
    const monthsInService = depreciationMonthsInYear(serviceStart, disposedDate, year)
    const input = { acquisitionCost, openingBookValue: opening, businessUseRatio, monthsInService }
    const { revisedBase: base = null, ...y }: DepreciationYear & { revisedBase?: Yen | null } =
      method === 'straight_line'
        ? straightLineYear({ ...input, rate: rates.rate, residual })
        : method === 'old_straight_line'
          ? oldStraightLineYear({ ...input, rate: rates.rate })
          : decliningBalanceYear({
              ...input,
              rate: rates.rate,
              revisedRate: rates.revisedRate ?? null,
              guaranteeRate: rates.guaranteeRate ?? null,
              revisedBase,
            })
    if (year >= first)
      years.push({ year, months: monthsInService, openingBookValue: opening, ...y })
    revisedBase = base
    opening = y.closingBookValue
  }
  return years
}

/** 礼金・権利金などを、効果の及ぶ期間（年数）で月割りにして同じ額ずつ償却する（所得税法施行令137条）。1円は残さない。 */
function equalYears(
  {
    acquisitionCost,
    serviceStart,
    businessUseRatio,
    opening: known,
    disposedDate = null,
  }: AssetTerms,
  period: number,
): AssetYear[] {
  const start = yearOf(serviceStart)
  const last = disposedDate ? yearOf(disposedDate) : start + period
  const years: AssetYear[] = []
  let opening = known?.bookValue ?? acquisitionCost
  for (let year = known?.year ?? start; year <= last && opening > 0; year++) {
    /** この年のはじめに、まだ償却していない月数。使い切る年に残りをすべて償却する。 */
    const rest =
      period * 12 - Math.max(0, (year - start) * 12 - (Number(serviceStart.slice(5, 7)) - 1))
    const months = Math.min(depreciationMonthsInYear(serviceStart, disposedDate, year), rest)
    const amount =
      months === rest
        ? opening
        : Math.min(applyRate(acquisitionCost, months, period * 12, 'ceil'), opening)
    const y = splitYear(opening, amount, businessUseRatio)
    years.push({ year, months, openingBookValue: opening, ...y })
    opening = y.closingBookValue
  }
  return years
}

/** 年ごとの額が先に決まっている方法。残りより多い額は、残りまでにする。 */
function byAmounts(
  { acquisitionCost, serviceStart, businessUseRatio, opening }: AssetTerms,
  amounts: [year: number, amount: number][],
): AssetYear[] {
  const from = opening?.year ?? yearOf(serviceStart)
  const years: AssetYear[] = []
  let rest = opening?.bookValue ?? acquisitionCost
  for (const [year, amount] of amounts.sort(([a], [b]) => a - b)) {
    const depreciation = Math.min(amount, rest)
    if (year < from || depreciation <= 0) continue
    const y = splitYear(rest, depreciation, businessUseRatio)
    years.push({ year, months: 12, openingBookValue: rest, ...y })
    rest = y.closingBookValue
  }
  return years
}

/** その年のはじめの未償却残高（償却が無い年にも答える）。 */
export function openingBookValueOf(
  terms: AssetTerms,
  schedule: readonly AssetYear[],
  year: number,
): Yen {
  const at = schedule.find((y) => y.year === year)
  if (at) return at.openingBookValue
  const before = schedule.filter((y) => y.year < year).at(-1)
  return before?.closingBookValue ?? terms.opening?.bookValue ?? terms.acquisitionCost
}

/** 私用で使っていた年数。6か月以上の端数は1年にし、6か月に満たない端数は捨てる。 */
export function privateUseYears(acquiredDate: string, serviceStart: string): number {
  const months =
    monthsBetween(acquiredDate, serviceStart) -
    (serviceStart.slice(8) < acquiredDate.slice(8) ? 1 : 0)
  return Math.max(0, Math.floor((months + 6) / 12))
}

/**
 * 私用で使っていた物を、事業で使い始めた日の未償却残高（所得税法施行令135条・国税庁 No.2109）。
 * 法定耐用年数の1.5倍（1年未満切捨て）の旧定額法で、私用の年数ぶん減らす。旧定額法なので取得価額の5%は残る。
 */
export function convertedBookValue({
  acquisitionCost,
  usefulLife,
  acquiredDate,
  serviceStart,
}: {
  acquisitionCost: Yen
  usefulLife: number
  acquiredDate: string
  serviceStart: string
}): Yen {
  const { num, den } = rateFraction(oldStraightLineRate(Math.floor(usefulLife * 1.5)))
  const lost = applyRate(
    acquisitionCost,
    9 * num * privateUseYears(acquiredDate, serviceStart),
    10 * den,
    'ceil',
  )
  return yen(Math.max(acquisitionCost - lost, oldResidual(acquisitionCost)))
}

/** 取得価額がこれより低い物は固定資産にせず、全額をその年の経費にする（所得税法施行令138条）。 */
export const ASSET_THRESHOLD = yen(100_000)
/** 一括償却を選べる取得価額（この金額未満。所得税法施行令139条）。 */
export const LUMP_SUM_LIMIT = yen(200_000)
/** 礼金・権利金などは、これより低ければ全額をその年の経費にする（所得税法施行令139条の2）。 */
export const PREPAID_THRESHOLD = yen(200_000)
/** この日より前に取得した資産は旧定額法・旧定率法。 */
const NEW_METHODS_FROM = '2007-04-01'
/** 200%定率法は、この日以後に取得した資産から。 */
const DECLINING_200_FROM = '2012-04-01'
/** 建物の設備と構築物が、定額法だけになった日。 */
const BUILDING_STRAIGHT_FROM = '2016-04-01'

export interface AssetFacts {
  kind: AssetKind
  acquisitionCost: Yen
  /** 買った数。建物とその設備では面積なので、判定に使わない。 */
  quantity: number
  acquiredDate: string
  /** 家で使っていた物を事業に回した。 */
  privateUse: boolean
  /** 少額特例の、その年の枠と、ほかの資産でもう使った額。青色申告でなければ null（特例を使えない）。 */
  minorSpecial: { used: Yen; cap: Yen } | null
}

const manYen = (amount: number): string => `${(amount / 10_000).toLocaleString('ja-JP')}万円`

/**
 * その償却のしかたを選べない理由。選べるなら null。建物とその設備・無形固定資産は定額法だけ、開業費は任意償却だけ、
 * 礼金・権利金などは均等償却だけ。金額の基準は、1台・1組ごとの値段に当てる（所得税基本通達49-39）。
 */
export function methodRefusal(
  method: DepreciationMethod,
  { kind, acquisitionCost, quantity, acquiredDate, privateUse, minorSpecial }: AssetFacts,
): string | null {
  const units = kind === 'building' ? 1 : Math.max(1, Math.floor(quantity))
  const cost = acquisitionCost / units
  if (method === 'voluntary')
    return kind === 'deferred' ? null : '任意償却は、開業費などの繰延資産だけです'
  if (kind === 'deferred') return '開業費などの繰延資産は、任意償却にします'
  if (kind === 'prepaid') {
    if (acquisitionCost < PREPAID_THRESHOLD)
      return `${manYen(PREPAID_THRESHOLD)}未満の礼金などは、その年の経費（地代家賃など）にします`
    return method === 'equal' ? null : '礼金・権利金などは、均等償却にします'
  }
  if (method === 'equal') return '均等償却は、礼金・権利金などだけです'
  if (cost < ASSET_THRESHOLD) {
    return units === 1
      ? '10万円未満の物は固定資産にせず、その年の経費（消耗品費など）にします'
      : `1つが${Math.floor(cost).toLocaleString('ja-JP')}円なので固定資産にせず、その年の経費（消耗品費など）にします。1組で使う物なら、数量を1にしてください`
  }
  if (privateUse && (method === 'minor_special' || method === 'lump_sum'))
    return '家で使っていた物は、減った分を引いた残りを、定額法か定率法で償却します'
  switch (method) {
    case 'minor_special': {
      if (minorSpecial === null) return '少額特例は、青色申告の人だけが使えます'
      const limit = minorAssetLimit(acquiredDate)
      if (cost >= limit) return `少額特例は${manYen(limit)}未満の物だけです`
      return acquisitionCost > minorSpecial.cap - minorSpecial.used
        ? capRefusal(minorSpecial)
        : null
    }
    case 'lump_sum':
      return cost < LUMP_SUM_LIMIT
        ? null
        : `一括償却は${LUMP_SUM_LIMIT / 10_000}万円未満の物だけです`
    case 'old_straight_line':
      return acquiredDate < NEW_METHODS_FROM
        ? null
        : '旧定額法は、2007年3月までに取得した物だけです'
    case 'straight_line':
      return acquiredDate < NEW_METHODS_FROM
        ? '2007年3月までに取得した物は、旧定額法で償却します'
        : null
    case 'declining_balance':
      if (kind === 'intangible') return '無形固定資産は、定額法だけです'
      if (kind === 'building')
        return acquiredDate < BUILDING_STRAIGHT_FROM
          ? '2016年3月までに取得した建物の設備の定率法は、このアプリでは扱えません'
          : '建物とその設備は、定額法だけです'
      return acquiredDate < DECLINING_200_FROM
        ? '2012年3月までに取得した物の定率法は、このアプリでは扱えません'
        : null
  }
}

/** 少額特例の1年の枠を超える理由。開業した年は、枠が月割りになる。 */
function capRefusal({ used, cap }: { used: Yen; cap: Yen }): string {
  const left = `残り${Math.max(0, cap - used).toLocaleString('ja-JP')}円`
  return cap === minorAssetAnnualCap(12)
    ? `少額特例は1年に${manYen(cap)}までです（${left}）`
    : `開業した年の少額特例は、月割りで${manYen(cap)}までです（${left}）`
}
