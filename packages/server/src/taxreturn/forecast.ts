import type { TaxForecastScenario, TaxForecastWhatIf, TaxForecast } from '@kanean/shared'
export type { TaxForecastScenario, TaxForecastWhatIf, TaxForecast }
import { type Yen, yen } from '@kanean/shared'
import {
  annualizeIncome,
  applyCarriedLosses,
  blueSpecialDeduction,
  computeConsumptionTax,
  computeIncomeTaxReturn,
  estimateBusinessTax,
  estimateDonationLimit,
  estimateResidentTax,
  familyWorkerDeduction,
  filingDeadline,
  netExports,
  nextYearPrepayment,
  resolveDeductions,
} from '@kanean/core'
import { and, eq, max, notInArray } from 'drizzle-orm'
import { journalEntries } from '../db/data/schema.js'
import type { DataDb } from '../db/router.js'
import { businessPeriod } from '../masters/businessSettings.js'
import { GENERATED_SOURCES } from '../closing/entries.js'
import { requireFiscalYear } from '../db/lookups.js'
import { filedTaxes } from '../filing/filed.js'
import { depreciationState } from '../fixedAssets/posting.js'
import { prorationState } from '../proration/proration.js'
import { profitAndLoss } from '../reports/reports.js'
import { buildBlueReturnSummary } from './blueReturn.js'
import { buildIncomeTaxReturn, usedAmounts } from './incomeTax.js'
import { buildConsumptionTaxReturn, collectTaxableSales } from './consumptionTax.js'

/**
 * 納税予測・期中 what-if シミュレーション（roadmap の差別化機能）の組成。
 *
 * confirmed 仕訳の期中実績（既存の申告組成 buildIncomeTaxReturn / buildBlueReturnSummary /
 * collectTaxableSales を再利用）を経過月数で年換算し、年間の税負担（所得税・住民税・個人事業税・
 * 消費税）を予測する。extraExpense / extraDeduction を与えると「もし追加で経費/所得控除を
 * 使ったら」の what-if を併算し、税負担差（delta）を返す。
 *
 * 税額計算チェーンは全て core の純関数（annualizeIncome → blueSpecialDeduction →
 * computeIncomeTaxReturn / estimateResidentTax / estimateBusinessTax / computeConsumptionTax）に委譲し、
 * 本モジュールは DB 組成と年換算の入力整形のみを担う（規約: 会計計算は core に隔離）。
 *
 * ⚠️ legalRisk:medium — 参考値・税理士確認前。応答の disclaimer を UI が必ず表示する前提。
 */

/** 予測 API 応答に含める免責（roadmap の「参考値・税理士サインオフ前」方針の吸収）。 */
export const TAX_FORECAST_DISCLAIMER =
  '確定した仕訳から計算した、おおよその額です。税理士に確認するまでは、参考の数字です。'

export interface TaxForecastOptions {
  /** what-if: 追加で使う経費（年額・非負円整数）。 */
  extraExpense?: Yen
  /** what-if: 追加の所得控除（年額・非負円整数。小規模企業共済・iDeCo 等の想定）。 */
  extraDeduction?: Yen
  /** 「今日」。既定は実時刻（テスト容易性のため注入可能）。 */
  now?: Date
}

interface Span {
  /** 始めの月から now まで。進行中の当月も1か月と数える。 */
  elapsed: number
  /** 始めの月から12月まで。 */
  months: number
}

/**
 * from（YYYY-MM-DD）の月から数えた、経過した月数と12月までの月数（suggestInitialFiscalYear と同じ
 * 「サーバ時刻を正とする」流儀で現地時刻の暦月比較）。始まる前は1（÷0回避の保守値）、年を過ぎたら全月にする。
 */
function spanFrom(from: string, now: Date): Span {
  const month = Number(from.slice(5, 7))
  const months = 13 - month
  const elapsed =
    (now.getFullYear() - Number(from.slice(0, 4))) * 12 + (now.getMonth() + 1 - month) + 1
  return { elapsed: Math.min(months, Math.max(1, elapsed)), months }
}

const annualize = (amount: Yen, { elapsed, months }: Span): Yen =>
  annualizeIncome(amount, elapsed, months)

/** 確定した仕訳のある、最後の日。決算の仕訳は12月31日の日付で入るので除く。 */
const lastEntryDate = (db: DataDb, fiscalYearId: number): string | null =>
  db
    .select({ date: max(journalEntries.entryDate) })
    .from(journalEntries)
    .where(
      and(
        eq(journalEntries.fiscalYearId, fiscalYearId),
        eq(journalEntries.status, 'confirmed'),
        notInArray(journalEntries.source, [...GENERATED_SOURCES]),
      ),
    )
    .all()[0].date

/** open 年度の年間税負担を予測する（＋任意の what-if）。年度が無ければ throw。 */
export function buildTaxForecast(
  db: DataDb,
  fiscalYearId: number,
  opts: TaxForecastOptions = {},
): TaxForecast {
  const fy = requireFiscalYear(db, fiscalYearId)
  const now = opts.now ?? new Date()
  const last = lastEntryDate(db, fiscalYearId)
  const filed = filedTaxes(db, fy)
  // 年の途中で開業した人は、開業した月から12月までに延ばす。消費税は、課税事業者になった月から。
  const { from: started } = businessPeriod(db, fy)
  const span = spanFrom(started, now)

  // 実績の組成は既存の申告チェーンを再利用（控除入力 taxReturnInputs・売上・㊸㊺・申告区分）。
  const actualReturn = buildIncomeTaxReturn(db, fiscalYearId)
  const amounts = usedAmounts(actualReturn)
  const blue = buildBlueReturnSummary(db, fiscalYearId)
  // 消費税は、課税売上（税込・税率と事業区分ごと）を年換算して、申告と同じ方法で計算する。
  // 返品・貸倒れと固定資産の売却は、いつもあるものではないので、年換算せずにそのまま足す。経費は控除額に
  // 影響しない（みなし仕入率・特例）ので、どちらのシナリオでも同じ額になる。計算できない税方式では 0 とし、
  // 理由を consumptionNote に入れる。
  const consumption = buildConsumptionTaxReturn(db, fiscalYearId)
  const taxable = collectTaxableSales(db, fiscalYearId, consumption.businessCategory)
  const taxableSpan =
    consumption.taxableFrom && consumption.taxableFrom > started
      ? spanFrom(consumption.taxableFrom, now)
      : span
  const interim = yen(consumption.inputs.interimNational + consumption.inputs.interimLocal)
  const consumptionDue = consumption.calc
    ? computeConsumptionTax({
        method: consumption.calc.method,
        sales: [
          ...taxable.sales.map((s) => ({ ...s, gross: annualize(s.gross, taxableSpan) })),
          ...taxable.assetSales,
        ],
        returns: taxable.returns,
        badDebts: taxable.badDebts,
        exports: annualize(netExports(taxable), taxableSpan),
        interim: {
          national: consumption.inputs.interimNational,
          local: consumption.inputs.interimLocal,
        },
      }).payable
    : yen(0)
  const consumptionTax = consumption.calc ? yen(consumptionDue + interim) : yen(0)

  // 年換算は青色申告特別控除**前**の㊸に対して行う。㊺（控除後）を直接年換算すると
  // 定額（年額）の青色控除まで 12/n 倍に膨らみ予測が過大控除になるため、
  // 年換算後の㊸へ core blueSpecialDeduction を改めて適用して㊺を出す。
  // 決算の仕訳は1年に1回なので、年換算から外して1年分をそのまま足す。減価償却と家事按分は、
  // まだ入れていなくても、いまの台帳と割合から見込む（家事按分は、これまでの経費にかかる分なので年換算する）。
  const depreciation = depreciationState(db, fiscalYearId)
  const proration = prorationState(db, fiscalYearId)
  const generated = profitAndLoss(db, fiscalYearId, { only: GENERATED_SOURCES }).netIncome
  const others = generated + (depreciation.bookedAmount ?? 0) - (proration.bookedAmount ?? 0)
  // 前の会計ソフトから移した償却の仕訳も、1年に1回。台帳のどの資産の分か分からないうちは、二重にならないように台帳の分を見込まない。
  const { matched, others: unmatched } = depreciation.outside
  const outside = yen(matched.amount + unmatched.reduce((sum, e) => sum + e.amount, 0))
  const planned =
    unmatched.length > 0 && depreciation.bookedAmount === null ? yen(0) : depreciation.amount
  const running = yen(blue.incomeBeforeDeduction - generated + proration.amount + outside)
  const projectedPre = yen(annualize(running, span) - planned - outside + others)

  // 源泉徴収は売上について回るので、売上と同じように1年分に延ばす。給与・予定納税・中間納付は、入れた額のまま。
  const { salary, losses } = actualReturn
  const withholding = yen(
    annualize(yen(actualReturn.withholding - salary.withholding), span) + salary.withholding,
  )
  const lossesByYear = Object.fromEntries(losses.years.map((y) => [y.year, y.amount]))
  const lossesTotal = losses.years.reduce((sum, y) => sum + y.amount, 0)

  const scenario = (
    preDeductionIncome: Yen,
    extraDeduction: Yen,
  ): TaxForecastScenario & { incomeTaxDue: Yen } => {
    const blueCalc = blueSpecialDeduction({
      year: actualReturn.year,
      incomeBeforeDeduction: preDeductionIncome,
      filingType: blue.filingType,
      bookkeeping: 'double_entry', // 本システムは複式簿記（blueReturn.ts と同じ前提）
      eTax: blue.eTax,
      qualifiedBooks: blue.qualifiedBooks,
    })
    // 白色申告の事業専従者控除は、所得税でも個人事業税でも引ける。
    const family = familyWorkerDeduction(preDeductionIncome, blue.familyWorkers)
    const businessIncome = yen(blueCalc.incomeAfter - family)
    const totalIncome = yen(businessIncome + salary.income)
    const carried = applyCarriedLosses({
      year: actualReturn.year,
      totalIncome,
      losses: lossesByYear,
      blue: blue.filingType === 'blue',
    }).used
    const incomeAfterLosses = yen(totalIncome - carried)
    // 控除は実績ではなく予測の所得で決め直す（基礎控除・医療費・配偶者などは所得で変わる）。
    const deductions = resolveDeductions({
      year: actualReturn.year,
      totalIncome,
      incomeAfterLosses,
      manual: amounts,
      worksheet: actualReturn.worksheet,
    })
    const basic = deductions.find((d) => d.key === 'basic')?.amount ?? 0
    const totalDeductions = deductions.reduce((sum, d) => sum + d.amount, 0) + extraDeduction
    const calc = computeIncomeTaxReturn({
      totalIncome: incomeAfterLosses,
      totalDeductions: yen(totalDeductions),
      taxCredit: yen(amounts.housingLoanCredit),
      withholding,
      estimatedPrepaid: actualReturn.estimatedPrepaid,
    })
    const donation = deductions.find((d) => d.key === 'donation')?.amount ?? 0
    // 住民税から引かれるのは、ふるさと納税の分だけ。控除額だけを入れているときは、ふるさと納税とみなす（控除額は、寄附した額から 2,000円を引いたもの）。
    const furusato = yen(
      actualReturn.worksheet.donation?.furusato ?? (donation > 0 ? donation + 2_000 : 0),
    )
    const resident = estimateResidentTax({
      year: actualReturn.year,
      totalIncome,
      carriedLosses: carried,
      otherDeductions: yen(totalDeductions - basic - donation),
      ...(furusato > 0 && { donation: { amount: furusato, incomeTaxTaxable: calc.taxableIncome } }),
    })
    const residentTax = resident.total
    // 個人事業税に青色申告特別控除の適用はない → 課税標準の概算に控除前㊸（年換算）を使う。青色申告の赤字は、こちらでも3年繰り越せる。
    const businessTax = estimateBusinessTax(
      yen(preDeductionIncome - family - lossesTotal),
      span.months,
    )
    return {
      businessIncome,
      taxableIncome: calc.taxableIncome,
      // 1年分の負担。源泉徴収と予定納税は先に納めた分なので、ここでは引かない。
      incomeTax: calc.taxWithSurtax,
      incomeTaxDue: calc.balance,
      residentTax,
      businessTax,
      consumptionTax,
      totalTax: yen(calc.taxWithSurtax + residentTax + businessTax + consumptionTax),
      donationLimit: estimateDonationLimit(resident.incomeLevy, calc.taxableIncome),
    }
  }

  const { incomeTaxDue, ...projected } = scenario(projectedPre, yen(0))

  let whatIf: TaxForecastWhatIf | undefined
  if (opts.extraExpense != null || opts.extraDeduction != null) {
    const extraExpense = opts.extraExpense ?? yen(0)
    const extraDeduction = opts.extraDeduction ?? yen(0)
    const { incomeTaxDue: _, ...s } = scenario(yen(projectedPre - extraExpense), extraDeduction)
    whatIf = { ...s, extraExpense, extraDeduction, delta: yen(s.totalTax - projected.totalTax) }
  }

  return {
    fiscalYearId,
    elapsedMonths: span.elapsed,
    months: span.months,
    lastMonth: last === null ? null : Number(last.slice(5, 7)),
    actual: { businessIncome: actualReturn.businessIncome, sales: actualReturn.businessRevenue },
    projected,
    whatIf,
    prepaid: yen(withholding + actualReturn.estimatedPrepaid + interim),
    atFiling: {
      incomeTax: {
        amount: incomeTaxDue,
        due: filingDeadline(actualReturn.year, 'income_tax'),
        filed: filed('income_tax'),
      },
      consumption: {
        amount: consumptionDue,
        due: filingDeadline(actualReturn.year, 'consumption'),
        filed: filed('consumption'),
      },
    },
    nextYearPrepayment: nextYearPrepayment(yen(projected.incomeTax - withholding)),
    assumed: [
      ...(planned !== (depreciation.bookedAmount ?? 0) ? (['depreciation'] as const) : []),
      ...(proration.amount !== (proration.bookedAmount ?? 0) ? (['proration'] as const) : []),
    ],
    consumptionNote: consumption.calc
      ? null
      : consumption.taxMethod === 'exempt'
        ? '納めません（免税）'
        : '計算できません（一般課税）',
    disclaimer: TAX_FORECAST_DISCLAIMER,
  }
}
