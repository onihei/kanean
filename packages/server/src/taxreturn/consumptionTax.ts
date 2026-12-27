import { and, eq, gte, lt } from 'drizzle-orm'
import { type TaxRate, type Yen, yen, isYen } from '@kanean/shared'
import type {
  BusinessCategory,
  ConsumptionInputsPatch,
  ConsumptionInputsView,
  ConsumptionMethod,
  ConsumptionTaxReturn,
} from '@kanean/shared'
import {
  basePeriodTurnover,
  computeConsumptionTax,
  interimFilingCount,
  netExports,
  SIMPLIFIED_SALES_LIMIT,
  SMALL_BUSINESS_SALES_LIMIT,
  specialReliefOf,
  type ConsumptionSalesLine,
  type TaxableSales,
} from '@kanean/core'
import type { DataDb } from '../db/router.js'
import {
  consumptionTaxInputs,
  fiscalYears,
  journalEntries,
  journalLines,
  taxCategories,
} from '../db/data/schema.js'
import { requireFiscalYear, taxYearOfFiscalYear } from '../db/lookups.js'
import { businessCategoryOf, getBusinessSettings } from '../masters/businessSettings.js'
import { accountIdsByLineCode } from '../reports/breakdowns.js'
import { profileOf } from './profile.js'

/**
 * 消費税及び地方消費税の申告額の組成（簡易課税・2割特例・3割特例）。
 *
 * 帳簿から税率・事業区分ごとの税込金額を集め、計算は core の computeConsumptionTax に任せる。
 * 中間納付額と基準期間の課税売上高は帳簿から確定できないので、年ごとの入力（consumption_tax_inputs）を使う。
 *
 * ⚠️ legalRisk:high — 事業区分と特例の適用可否は申告者/税理士の判断。本表は参考値。
 */

/** 事業区分が未設定のときに使う区分（サービス業等）。 */
const FALLBACK_CATEGORY: BusinessCategory = 5

const isTaxRate = (rate: number | null): rate is TaxRate => rate === 10 || rate === 8 || rate === 1

/**
 * 確定した仕訳から、税率・事業区分ごとの課税売上・返還等・貸倒れ（税込）を集める。
 * 年の途中で課税事業者になった年は、その日からの分だけを集める。
 *
 * 売上の科目に入っていない課税売上は、事業で使っていた固定資産を売った代金（譲渡所得になるので、
 * 事業の売上には入らない）。消費税の申告書では、事業の売上と別の区分に書く。
 */
export function collectTaxableSales(
  db: DataDb,
  fiscalYearId: number,
  defaultCategory: BusinessCategory,
): TaxableSales {
  return salesIn(db, fiscalYearId, defaultCategory, {
    from: requireFiscalYear(db, fiscalYearId).taxableFrom,
  })
}

function salesIn(
  db: DataDb,
  fiscalYearId: number,
  defaultCategory: BusinessCategory,
  { from, before }: { from?: string | null; before?: string | null },
): TaxableSales {
  const revenue = new Set(accountIdsByLineCode(db, 'AOIRO.PL.SALES'))
  const lines = db
    .select({
      accountId: journalLines.accountId,
      side: journalLines.side,
      amount: journalLines.amount,
      source: journalEntries.source,
      taxability: taxCategories.taxability,
      direction: taxCategories.direction,
      rate: taxCategories.rate,
      adjustment: taxCategories.adjustment,
      simplifiedCategory: taxCategories.simplifiedCategory,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
    .leftJoin(taxCategories, eq(journalLines.taxCategoryId, taxCategories.id))
    .where(
      and(
        eq(journalEntries.fiscalYearId, fiscalYearId),
        eq(journalEntries.status, 'confirmed'),
        from ? gte(journalEntries.entryDate, from) : undefined,
        before ? lt(journalEntries.entryDate, before) : undefined,
      ),
    )
    .all()

  const sales = new Map<string, ConsumptionSalesLine>()
  const assetSales = new Map<string, ConsumptionSalesLine>()
  const returns = new Map<string, ConsumptionSalesLine>()
  const result = {
    badDebts: {} as Partial<Record<TaxRate, Yen>>,
    exports: yen(0),
    exportReturns: yen(0),
    nonTaxable: yen(0),
    outOfScope: yen(0),
  }
  for (const l of lines) {
    const inRevenue = revenue.has(l.accountId)
    // 売上は貸方、返還等と貸倒れは借方が増える側。反対側の明細（取消し・訂正）は差し引く。
    const amount =
      (l.side === 'credit') === (l.adjustment === null || l.adjustment === 'none')
        ? l.amount
        : -l.amount
    if (l.taxability === 'zero_rated') {
      const key = l.adjustment === 'return' ? 'exportReturns' : 'exports'
      result[key] = yen(result[key] + amount)
      continue
    }
    if (l.taxability !== 'taxable' || l.direction !== 'sale' || !isTaxRate(l.rate)) {
      if (!inRevenue) continue
      const key = l.taxability === 'non_taxable' ? 'nonTaxable' : 'outOfScope'
      result[key] = yen(result[key] + (l.side === 'credit' ? l.amount : -l.amount))
      continue
    }
    if (l.adjustment === 'bad_debt') {
      result.badDebts[l.rate] = yen((result.badDebts[l.rate] ?? 0) + amount)
      continue
    }
    // 事業で使っていた固定資産の売却は第4種。計算の方法を変える前に記録した仕訳には、区分が付いていない。
    const sold = l.adjustment !== 'return' && (l.source === 'sale' || !inRevenue)
    const category = businessCategoryOf(l.simplifiedCategory) ?? (sold ? 4 : defaultCategory)
    const into = l.adjustment === 'return' ? returns : inRevenue ? sales : assetSales
    const key = `${l.rate}/${category}`
    into.set(key, { rate: l.rate, category, gross: yen((into.get(key)?.gross ?? 0) + amount) })
  }
  const sorted = (m: Map<string, ConsumptionSalesLine>) =>
    [...m.values()]
      .filter((l) => l.gross !== 0)
      .sort((a, b) => b.rate - a.rate || a.category - b.category)
  return {
    ...result,
    sales: sorted(sales),
    assetSales: sorted(assetSales),
    returns: sorted(returns),
  }
}

const NO_INPUTS: ConsumptionInputsView = {
  specialRelief: false,
  basePeriodSales: null,
  interimNational: yen(0),
  interimLocal: yen(0),
}

export function getConsumptionInputs(db: DataDb, fiscalYearId: number): ConsumptionInputsView {
  const row = db
    .select()
    .from(consumptionTaxInputs)
    .where(eq(consumptionTaxInputs.fiscalYearId, fiscalYearId))
    .all()[0]
  if (!row) return NO_INPUTS
  return {
    specialRelief: row.specialRelief,
    basePeriodSales: row.basePeriodSales == null ? null : yen(row.basePeriodSales),
    interimNational: yen(row.interimNational),
    interimLocal: yen(row.interimLocal),
  }
}

/** 年ごとの入力を保存する（送られた項目だけ反映）。 */
export function saveConsumptionInputs(
  db: DataDb,
  fiscalYearId: number,
  patch: ConsumptionInputsPatch,
): void {
  const next = { ...getConsumptionInputs(db, fiscalYearId), ...patch }
  const amount = (label: string, v: number, unit = 1): void => {
    if (!isYen(v) || v < 0) throw new Error(`${label}は0以上の整数で指定してください`)
    if (v % unit !== 0) throw new Error(`${label}は${unit}円単位で指定してください`)
  }
  amount('中間納付税額', next.interimNational, 100)
  amount('中間納付譲渡割額', next.interimLocal, 100)
  if (next.basePeriodSales != null) amount('基準期間の課税売上高', next.basePeriodSales)
  const values = {
    specialRelief: next.specialRelief,
    basePeriodSales: next.basePeriodSales,
    interimNational: next.interimNational,
    interimLocal: next.interimLocal,
    updatedAt: new Date().toISOString(),
  }
  db.insert(consumptionTaxInputs)
    .values({ fiscalYearId, ...values })
    .onConflictDoUpdate({ target: consumptionTaxInputs.fiscalYearId, set: values })
    .run()
}

/** 基準期間（前々年）の課税売上高。入力が無ければ、この帳簿にある前々年の課税売上から求める。 */
function basePeriodOf(
  db: DataDb,
  year: number,
  inputs: ConsumptionInputsView,
  defaultCategory: BusinessCategory,
): ConsumptionTaxReturn['basePeriod'] {
  const base = year - 2
  if (inputs.basePeriodSales != null)
    return { year: base, sales: inputs.basePeriodSales, source: 'input', untaxed: null }
  const fy = db
    .select()
    .from(fiscalYears)
    .where(eq(fiscalYears.startDate, `${base}-01-01`))
    .all()[0]
  if (!fy) return { year: base, sales: null, source: null, untaxed: null }
  const { taxMethod, taxableFrom } = profileOf(fy)
  const exempt = taxMethod === 'exempt'
  const sales = basePeriodTurnover({
    taxed: exempt ? null : salesIn(db, fy.id, defaultCategory, { from: taxableFrom }),
    untaxed:
      exempt || taxableFrom ? salesIn(db, fy.id, defaultCategory, { before: taxableFrom }) : null,
  })
  return {
    year: base,
    sales,
    source: 'book',
    untaxed: exempt ? 'all' : taxableFrom ? 'part' : null,
  }
}

/** 設定の方式を、その年分には使えないと分かる理由。売上の額と登録番号から分かることだけを言う。 */
function methodProblemOf(
  year: number,
  { sales, year: base }: ConsumptionTaxReturn['basePeriod'],
  method: ConsumptionMethod | null,
  exempt: boolean,
  /** 免税にしているが、この年にはもうインボイスの登録をしていたとみられる。 */
  registered: boolean,
): string | null {
  if (registered)
    return 'インボイスの登録番号が設定に入っています。登録していると、売上の額にかかわらず消費税の申告が必要です'
  if (sales === null) return null
  if (exempt && sales > SMALL_BUSINESS_SALES_LIMIT)
    return `${base}年の課税売上が1,000万円を超えているので、${year}年分は消費税の申告が必要です`
  if (method === 'simplified' && sales > SIMPLIFIED_SALES_LIMIT)
    return `${base}年の課税売上が5,000万円を超えているので、${year}年分は簡易課税を使えません`
  if ((method === 'special20' || method === 'special30') && sales > SMALL_BUSINESS_SALES_LIMIT) {
    return `${base}年の課税売上が1,000万円を超えているので、${year}年分は${method === 'special20' ? 2 : 3}割特例を使えません`
  }
  return null
}

/** 登録番号があり、あとの年度で課税事業者になっていない（なっていれば、登録したのはその年とみる）。 */
function isRegistered(db: DataDb, year: number): boolean {
  if (getBusinessSettings(db).invoiceRegNo === null) return false
  return db
    .select()
    .from(fiscalYears)
    .where(gte(fiscalYears.startDate, `${year + 1}-01-01`))
    .all()
    .every((y) => y.taxMethod === 'exempt')
}

/** その年分の消費税申告額を組成する。 */
export function buildConsumptionTaxReturn(db: DataDb, fiscalYearId: number): ConsumptionTaxReturn {
  const year = taxYearOfFiscalYear(db, fiscalYearId)
  const profile = profileOf(requireFiscalYear(db, fiscalYearId))
  const inputs = getConsumptionInputs(db, fiscalYearId)
  const businessCategory = profile.taxBusinessCategory ?? FALLBACK_CATEGORY
  const basePeriod = basePeriodOf(db, year, inputs, businessCategory)

  const special = specialReliefOf(year)
  const withinSalesLimit =
    basePeriod.sales == null ? null : basePeriod.sales <= SMALL_BUSINESS_SALES_LIMIT
  const applied = special != null && inputs.specialRelief
  const simplified = profile.taxMethod === 'simplified'
  const exempt = profile.taxMethod === 'exempt'
  const method: ConsumptionMethod | null = exempt
    ? null
    : applied
      ? special
      : simplified
        ? 'simplified'
        : null

  const taxable = collectTaxableSales(db, fiscalYearId, businessCategory)
  const { returns, badDebts } = taxable
  const interim = { national: inputs.interimNational, local: inputs.interimLocal }
  const calcWith = (m: ConsumptionMethod) =>
    computeConsumptionTax({
      method: m,
      sales: [...taxable.sales, ...taxable.assetSales],
      returns,
      badDebts,
      exports: netExports(taxable),
      interim,
    })
  const calc = method ? calcWith(method) : null
  // 比較できるのは、簡易課税を選んでいて特例も使える年分だけ。
  const other: ConsumptionMethod | null =
    simplified && special && (applied || withinSalesLimit !== false)
      ? applied
        ? 'simplified'
        : special
      : null

  return {
    year,
    taxMethod: profile.taxMethod,
    taxableFrom: profile.taxableFrom,
    calc,
    note: calc
      ? null
      : exempt
        ? '免税事業者の設定なので、消費税の申告額は計算しません。'
        : `一般課税の納税額は計算できません。${special ? `簡易課税の届出を出しているか、${special === 'special20' ? 2 : 3}割特例を使える人なら、選ぶと計算します。` : '簡易課税の届出を出しているなら、設定で選ぶと計算します。'}`,
    methodProblem: methodProblemOf(
      year,
      basePeriod,
      method,
      exempt,
      exempt && isRegistered(db, year),
    ),
    businessCategory,
    businessCategorySet: profile.taxBusinessCategory != null,
    specialRelief: special && {
      rate: special === 'special20' ? 20 : 30,
      applied: applied && !exempt,
      withinSalesLimit,
    },
    alternative: other && { method: other, payable: calcWith(other).payable },
    basePeriod,
    nextYearInterimCount: calc ? interimFilingCount(calc.nationalTax) : 0,
    inputs,
  }
}
