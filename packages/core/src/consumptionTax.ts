import { applyRate, yen, type TaxRate, type Yen } from '@kanean/shared'
import type {
  BusinessCategory,
  ByTaxRate,
  ConsumptionCategoryRow,
  ConsumptionCreditOption,
  ConsumptionMethod,
  ConsumptionTaxCalc,
} from '@kanean/shared'
import { NATIONAL_FRACTION, nationalTaxOf } from './tax.js'

/**
 * 消費税及び地方消費税の申告額（簡易課税・2割特例・3割特例）。accounting-spec §3。
 *
 * 計算の順序と端数処理は、付表4-3・付表5-3・付表6 と第一表の欄のとおり（割戻し計算）:
 * 税込の課税売上高から税抜額を求め、税率ごとに円未満を切り捨てながら積み上げ、最後に合計欄で
 * 百円未満を切り捨てる。途中の欄をまとめて計算すると1円単位で様式と食い違うので、欄ごとに計算する。
 *
 * 税率 1% の飲食料品は、簡易課税でも特例でも、売上の税額と同じ額を控除する（納める税額は出ない）。
 * 事業区分の割合（75% ルール）は、1% の売上を除いて計算する。
 */

/** 事業区分別のみなし仕入率（%）。 */
export const DEEMED_PURCHASE_PERCENT: Readonly<Record<BusinessCategory, number>> = {
  1: 90,
  2: 80,
  3: 70,
  4: 60,
  5: 50,
  6: 40,
}

export const BUSINESS_CATEGORIES: readonly BusinessCategory[] = [1, 2, 3, 4, 5, 6]

/** 特例で控除する割合（%）。残りが納付する割合になる。 */
const SPECIAL_CREDIT_PERCENT = { special20: 80, special30: 70 } as const

/** 事業区分ごとの税込金額。 */
export interface ConsumptionSalesLine {
  rate: TaxRate
  category: BusinessCategory
  /** 税込の金額。 */
  gross: Yen
}

/** 帳簿から集めた、消費税の申告に使う金額（税込）。 */
export interface TaxableSales {
  /** 事業の課税売上（返還等を差し引く前）。 */
  sales: readonly ConsumptionSalesLine[]
  /** 事業で使っていた固定資産を売った代金。 */
  assetSales: readonly ConsumptionSalesLine[]
  /** 売上の返品・値引き・割戻し。 */
  returns: readonly ConsumptionSalesLine[]
  /** 貸倒れになった売掛金等。 */
  badDebts: Partial<Record<TaxRate, Yen>>
  /** 輸出などの免税売上（返品・値引きを差し引く前）と、その返品・値引き。 */
  exports: Yen
  exportReturns: Yen
  /** 事業の売上のうち、非課税のものと、対象外（不課税）のもの。 */
  nonTaxable: Yen
  outOfScope: Yen
}

export interface ConsumptionTaxInput {
  method: ConsumptionMethod
  /** 課税売上（税込・返還等を差し引く前）。 */
  sales: readonly ConsumptionSalesLine[]
  /** 売上の返品・値引き・割戻し（税込）。 */
  returns?: readonly ConsumptionSalesLine[]
  /** 貸倒れになった売掛金等（税込）。 */
  badDebts?: Partial<Record<TaxRate, Yen>>
  /** 貸倒れにした後で回収した売掛金等（税込）。 */
  recovered?: Partial<Record<TaxRate, Yen>>
  /** 輸出などの免税売上（返品・値引きを引いた後）。税額には影響せず、課税売上高に入る。 */
  exports?: Yen
  /** 中間納付した税額。 */
  interim?: { national: Yen; local: Yen }
}

const RATES: readonly TaxRate[] = [1, 8, 10]
/** みなし仕入率や特例の割合を掛ける税率。 */
const DEEMED_RATES: readonly TaxRate[] = [8, 10]
const COLUMN = { 1: 'food', 8: 'reduced', 10: 'standard' } as const

/** 税率ごとに計算して、合計欄は足し算で求める。 */
function byRate(calc: (rate: TaxRate) => number): ByTaxRate {
  const food = yen(calc(1))
  const reduced = yen(calc(8))
  const standard = yen(calc(10))
  return { food, reduced, standard, total: yen(food + reduced + standard) }
}

const of = (v: ByTaxRate, rate: TaxRate): Yen => v[COLUMN[rate]]

/** 控除税額。飲食料品の 1% 分は、計算の基礎になる税額の全額を控除する。 */
const creditOf = (base: ByTaxRate, calc: (rate: TaxRate) => number): ByTaxRate =>
  byRate((r) => (r === 1 ? base.food : calc(r)))

/** 税込額から税抜額（×100/101・×100/108・×100/110、円未満切捨て）。 */
export function netOfTax(gross: Yen, rate: TaxRate): Yen {
  return applyRate(gross, 100, 100 + rate, 'floor')
}

/** 税込額に含まれる国税分（×0.78/101・×6.24/108・×7.8/110、円未満切捨て）。 */
function nationalTaxIn(gross: number, rate: TaxRate): number {
  const { num, den } = NATIONAL_FRACTION[rate]
  return applyRate(yen(gross), num * 100, den * (100 + rate), 'floor')
}

const floorTo = (value: number, unit: number): Yen => yen(Math.floor(value / unit) * unit)
const sum = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0)

function grossOf(
  lines: readonly ConsumptionSalesLine[],
  rate: TaxRate,
  category?: BusinessCategory,
): number {
  return sum(
    lines
      .filter((l) => l.rate === rate && (category == null || l.category === category))
      .map((l) => l.gross),
  )
}

/** 事業区分ごとの課税売上高と消費税額（付表5-3 Ⅲ(1)(2)）。売上のある区分だけを、飲食料品の 1% を除いて返す。 */
function categoryRows(
  sales: readonly ConsumptionSalesLine[],
  returns: readonly ConsumptionSalesLine[],
): ConsumptionCategoryRow[] {
  const rows = BUSINESS_CATEGORIES.filter((c) =>
    DEEMED_RATES.some((r) => grossOf(sales, r, c) !== 0),
  ).map((category) => {
    // 返品・値引きがその区分の売上を上回っても、区分の売上高・税額は 0 までにする。
    const lessReturns = (value: (gross: number, rate: TaxRate) => number) =>
      byRate((r) =>
        r === 1
          ? 0
          : Math.max(
              0,
              value(grossOf(sales, r, category), r) - value(grossOf(returns, r, category), r),
            ),
      )
    return {
      category,
      sales: lessReturns((gross, r) => netOfTax(yen(gross), r)),
      salesTax: lessReturns(nationalTaxIn),
    }
  })
  const total = sum(rows.map((r) => r.sales.total))
  return rows.map((r) => ({
    ...r,
    sharePercent: total > 0 ? Math.floor((r.sales.total * 1000) / total) / 10 : 0,
  }))
}

const PRINCIPLE_BOX = '⑳'
const ONE75_BOX = '㉑'
/** 2種類で75%以上の欄（㉒〜㊱）。第1種と第2種・第1種と第3種…第5種と第6種の順に並ぶ。 */
const TWO75_BOXES = [...'㉒㉓㉔㉕㉖㉗㉘㉙㉚㉛㉜㉝㉞㉟㊱']

/** 選べる計算式区分をすべて計算し、控除額の大きい順に返す（付表5-3 Ⅱ・Ⅲ(3)）。 */
function creditOptions(
  rows: readonly ConsumptionCategoryRow[],
  base: ByTaxRate,
): ConsumptionCreditOption[] {
  if (rows.length === 0) return []
  const percent = (c: BusinessCategory) => DEEMED_PURCHASE_PERCENT[c]
  const flat = (c: BusinessCategory) =>
    creditOf(base, (r) => applyRate(of(base, r), percent(c), 100, 'floor'))
  if (rows.length === 1) {
    const { category } = rows[0]
    return [{ kind: 'only', box: '⑤', categories: [category], credit: flat(category) }]
  }

  const salesTotal = sum(rows.map((r) => r.sales.total))
  const taxOf = (row: ConsumptionCategoryRow, r: TaxRate) => of(row.salesTax, r)
  const taxTotal = (r: TaxRate) => sum(rows.map((row) => taxOf(row, r))) // ⑬
  const deemed = (tax: number, c: BusinessCategory) => applyRate(yen(tax), percent(c), 100, 'floor')
  // ④ ×（区分ごとの税額 × みなし仕入率 の合計）÷ ⑬
  const weighted = (numerator: (r: TaxRate) => number) =>
    creditOf(base, (r) =>
      taxTotal(r) === 0 ? 0 : applyRate(of(base, r), numerator(r), taxTotal(r), 'floor'),
    )
  const atLeast75 = (sales: number) => sales * 100 >= salesTotal * 75

  const options: ConsumptionCreditOption[] = [
    {
      kind: 'principle',
      box: PRINCIPLE_BOX,
      categories: rows.map((r) => r.category),
      credit: weighted((r) => sum(rows.map((row) => deemed(taxOf(row, r), row.category)))),
    },
  ]
  for (const row of rows) {
    if (atLeast75(row.sales.total)) {
      options.push({
        kind: 'one75',
        box: ONE75_BOX,
        categories: [row.category],
        credit: flat(row.category),
      })
    }
  }
  // 2種類の特例は、3種類以上の事業があるときだけ使う（2種類だけなら原則計算と同じ式になる）。
  if (rows.length >= 3) {
    let box = 0
    for (const high of BUSINESS_CATEGORIES) {
      for (const low of BUSINESS_CATEGORIES.filter((c) => c > high)) {
        const a = rows.find((r) => r.category === high)
        const b = rows.find((r) => r.category === low)
        if (a && b && atLeast75(a.sales.total + b.sales.total)) {
          options.push({
            kind: 'two75',
            box: TWO75_BOXES[box],
            categories: [high, low],
            credit: weighted(
              (r) => deemed(taxOf(a, r), high) + deemed(taxTotal(r) - taxOf(a, r), low),
            ),
          })
        }
        box += 1
      }
    }
  }
  return options.sort((a, b) => b.credit.total - a.credit.total)
}

/** 課税売上高（税抜）。輸出などの免税売上を足し、返品・値引きを引く。第一表⑮ */
function taxableTurnover(
  sales: readonly ConsumptionSalesLine[],
  returns: readonly ConsumptionSalesLine[],
  exports: Yen,
): Yen {
  const net = (lines: readonly ConsumptionSalesLine[]) =>
    sum(RATES.map((r) => netOfTax(yen(grossOf(lines, r)), r)))
  return yen(net(sales) - net(returns) + exports)
}

/**
 * 基準期間の課税売上高。課税事業者だった期間の売上は税抜きにし、免税だった期間の売上はそのまま数える
 * （消費税が含まれていないので税抜きにしない。消費税法基本通達1-4-5）。
 */
export function basePeriodTurnover({
  taxed,
  untaxed,
}: {
  taxed: TaxableSales | null
  untaxed: TaxableSales | null
}): Yen {
  const gross = (t: TaxableSales) =>
    sum([...t.sales, ...t.assetSales].map((l) => l.gross)) -
    sum(t.returns.map((l) => l.gross)) +
    netExports(t)
  return yen(
    (taxed
      ? taxableTurnover([...taxed.sales, ...taxed.assetSales], taxed.returns, netExports(taxed))
      : 0) + (untaxed ? gross(untaxed) : 0),
  )
}

export const netExports = ({
  exports,
  exportReturns,
}: Pick<TaxableSales, 'exports' | 'exportReturns'>): Yen => yen(exports - exportReturns)

/** 消費税及び地方消費税の税額を、申告書の欄ごとに計算する。 */
export function computeConsumptionTax(input: ConsumptionTaxInput): ConsumptionTaxCalc {
  const { method, sales, returns = [], badDebts = {}, recovered = {}, exports = yen(0) } = input
  const interim = input.interim ?? { national: yen(0), local: yen(0) }

  const taxableSales = byRate((r) => netOfTax(yen(grossOf(sales, r)), r))
  const taxBase = byRate((r) => floorTo(of(taxableSales, r), 1000))
  const salesTax = byRate((r) => nationalTaxOf(of(taxBase, r), r))
  const recoveredTax = byRate((r) => nationalTaxIn(recovered[r] ?? 0, r))
  const returnTax = byRate((r) => nationalTaxIn(grossOf(returns, r), r))
  const badDebtTax = byRate((r) => nationalTaxIn(badDebts[r] ?? 0, r))
  const creditBase = byRate((r) =>
    Math.max(0, of(salesTax, r) + of(recoveredTax, r) - of(returnTax, r)),
  )
  const periodSales = taxableTurnover(sales, returns, exports)

  const categories = categoryRows(sales, returns)
  const options: ConsumptionCreditOption[] =
    method === 'simplified'
      ? creditOptions(categories, creditBase)
      : [
          {
            kind: 'special',
            box: '⑦',
            categories: [],
            credit: creditOf(creditBase, (r) =>
              applyRate(of(creditBase, r), SPECIAL_CREDIT_PERCENT[method], 100, 'floor'),
            ),
          },
        ]
  const purchaseCredit = options[0]?.credit ?? creditOf(creditBase, () => 0)

  const creditTotal = byRate((r) => of(purchaseCredit, r) + of(returnTax, r) + of(badDebtTax, r))
  const balance = salesTax.total + recoveredTax.total - creditTotal.total
  const nationalTax = floorTo(Math.max(0, balance), 100)
  const nationalRefund = yen(Math.max(0, -balance))
  // 地方消費税は国税の 22/78（税率によらず一定）。
  const localTax = floorTo(applyRate(nationalTax, 22, 78, 'floor'), 100)
  const localRefund = applyRate(nationalRefund, 22, 78, 'floor')

  return {
    method,
    taxableSales,
    taxBase,
    salesTax,
    recoveredTax,
    purchaseCredit,
    returnTax,
    badDebtTax,
    creditTotal,
    creditBase,
    nationalRefund,
    nationalTax,
    localRefund,
    localTax,
    interim,
    nationalPayable: yen(Math.max(0, nationalTax - interim.national)),
    nationalInterimRefund: yen(Math.max(0, interim.national - nationalTax)),
    localPayable: yen(Math.max(0, localTax - interim.local)),
    localInterimRefund: yen(Math.max(0, interim.local - localTax)),
    payable: yen(
      nationalTax + localTax - interim.national - interim.local - nationalRefund - localRefund,
    ),
    periodSales,
    categories,
    creditOptions: options,
  }
}

/** 個人事業者がその年分に使える特例（インボイス登録で課税事業者になった人向け）。 */
export function specialReliefOf(year: number): 'special20' | 'special30' | null {
  if (year >= 2023 && year <= 2026) return 'special20'
  if (year === 2027 || year === 2028) return 'special30'
  return null
}

/** 特例・免税の判定に使う、基準期間の課税売上高の上限。 */
export const SMALL_BUSINESS_SALES_LIMIT = yen(10_000_000)
/** 簡易課税を使える、基準期間の課税売上高の上限。 */
export const SIMPLIFIED_SALES_LIMIT = yen(50_000_000)

/** 差引税額（国税・年額）から決まる、翌年の中間申告の回数。 */
export function interimFilingCount(nationalTax: Yen): 0 | 1 | 3 | 11 {
  if (nationalTax > 48_000_000) return 11
  if (nationalTax > 4_000_000) return 3
  return nationalTax > 480_000 ? 1 : 0
}
