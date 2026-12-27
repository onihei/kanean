import { and, between, count, eq, sql } from 'drizzle-orm'
import { FOOD_RATE_CUT } from '@kanean/shared'
import { buildFilingInstructionSheet } from '@kanean/core'
import type {
  ClosingStatus,
  ConsumptionMethod,
  FilingPrecheck,
  FilingIssue,
  FilingInstructionSheet,
  FixedAssetView,
} from '@kanean/shared'
import type { DataDb } from '../db/router.js'
import { journalEntries, journalLines, taxCategories } from '../db/data/schema.js'
import { localToday, requireFiscalYear, taxYearOfFiscalYear } from '../db/lookups.js'
import { closingStatus } from '../closing/status.js'
import { assetAccounts } from '../fixedAssets/accounts.js'
import { listFixedAssets } from '../fixedAssets/register.js'
import { getBusinessSettings } from '../masters/businessSettings.js'
import { accountAggregates, trialBalance } from '../reports/reports.js'
import { buildBlueReturnStatement } from '../reports/blueReturnStatement.js'
import { buildBlueBalanceSheet } from '../reports/blueBalanceSheet.js'
import { depreciationBreakdown } from '../reports/breakdowns.js'
import { buildBlueReturnSummary } from '../taxreturn/blueReturn.js'
import { buildBlueStatementReport } from '../taxreturn/blueStatement.js'
import {
  buildIncomeTaxReturn,
  unevenPrepaid,
  type IncomeTaxReturn,
} from '../taxreturn/incomeTax.js'
import { buildConsumptionTaxReturn, collectTaxableSales } from '../taxreturn/consumptionTax.js'
import { taxProfile } from '../taxreturn/profile.js'

/**
 * 申告の提出支援（filing spec）。
 *  - precheck: 申告前の前提を決定的に判定（blocking / warning）。「提出可能」は語彙に無い。
 *  - instruction sheet: tax-return の組成 organ を core の射影で作成コーナー転記値一覧へ写す。
 * 提出の事実の記録は records.ts。
 * ⚠️ legalRisk:high — 出力は税理士サインオフ前の参考値。
 */

const PRECHECK_DISCLAIMER =
  'ここで何も見つからなくても、そのまま出せるとは限りません。最後は税理士か税務署に確かめてください。'

/** 申告前の点検。帳簿・決算の仕訳・申告の入力を順に見て、直すところを開く画面とともに返す。 */
export function filingPrecheck(db: DataDb, fiscalYearId: number): FilingPrecheck {
  const status = closingStatus(db, fiscalYearId)
  const year = taxYearOfFiscalYear(db, fiscalYearId)
  const elsewhere = status.checks.includes('elsewhere')
  return {
    fiscalYearId,
    year,
    issues: [
      ...(elsewhere
        ? [
            {
              level: 'warning',
              code: 'filed_elsewhere',
              message: `${year}年分は、前の会計ソフトで申告した年度です。この帳簿からは申告しません`,
              screen: 'closing',
            } satisfies FilingIssue,
          ]
        : []),
      ...bookIssues(db, fiscalYearId, status),
      ...(elsewhere
        ? []
        : [
            ...closingIssues(db, fiscalYearId, status),
            ...assetSaleIssue(db, fiscalYearId),
            ...taxInputIssues(db, fiscalYearId),
          ]),
    ],
    draftCount: status.entries.drafts,
    disclaimer: PRECHECK_DISCLAIMER,
  }
}

const yenText = (n: number): string => `${n.toLocaleString('ja-JP')}円`
const METHOD_NAME: Record<ConsumptionMethod, string> = {
  simplified: '簡易課税',
  special20: '2割特例',
  special30: '3割特例',
}

/** 帳簿そのもの（貸借・確認待ち・口座の残高）。 */
function bookIssues(
  db: DataDb,
  fiscalYearId: number,
  { entries, balances, oddBalances }: ClosingStatus,
): FilingIssue[] {
  const issues: FilingIssue[] = []
  if (!trialBalance(db, fiscalYearId).balanced) {
    issues.push({
      level: 'blocking',
      code: 'trial_unbalanced',
      message: '借方と貸方の合計が一致していません',
      screen: 'trial',
    })
  }
  // 様式の貸借対照表の一致（期首残高・元入金の連結を含む）。
  if (!buildBlueBalanceSheet(db, fiscalYearId).balanced) {
    issues.push({
      level: 'blocking',
      code: 'bs_unbalanced',
      message: '貸借対照表の左右の合計が一致していません。開始残高と元入金を確かめてください',
      screen: 'bs',
    })
  }
  // 確認待ちの仕訳は集計に入らない。黙って落とさない。
  if (entries.drafts > 0) {
    issues.push({
      level: 'warning',
      code: 'drafts_pending',
      message: `確認待ちの仕訳が${entries.drafts}件あります。確定するまで、申告書の金額に入りません`,
      screen: 'services',
    })
  }
  if (entries.unbookedRows > 0) {
    issues.push({
      level: 'warning',
      code: 'rows_unbooked',
      message: `仕訳になっていない取込明細が${entries.unbookedRows}件あります`,
      screen: 'raw',
    })
  }
  if (entries.suspense) {
    const { accountId, amount } = entries.suspense
    issues.push({
      level: 'warning',
      code: 'suspense_remaining',
      message: `未確定勘定に${yenText(Math.abs(amount))}残っています。使い途に合う科目へ直してください`,
      screen: 'trial',
      ledger: { accountId, subAccountId: null },
    })
  }
  for (const { label, difference, gaps } of balances.unbalanced) {
    const what =
      difference === 0
        ? `の明細に抜けがあるようです（残高がつながらないところが${gaps}か所）`
        : `の残高が、明細と帳簿で${yenText(Math.abs(difference))}違います`
    issues.push({
      level: 'warning',
      code: 'balance_unmatched',
      message: `${label}${what}`,
      screen: 'reconcile',
    })
  }
  for (const { accountId, subAccountId, title, detail } of oddBalances) {
    issues.push({
      level: 'warning',
      code: 'balance_below_zero',
      message: `${title}。${detail}`,
      screen: 'trial',
      ledger: { accountId, subAccountId },
    })
  }
  return issues
}

/** 決算の仕訳。 */
function closingIssues(
  db: DataDb,
  fiscalYearId: number,
  {
    depreciation,
    proration,
    allowance,
    consumptionTax,
    stock,
    checks,
    filing: { year },
  }: ClosingStatus,
): FilingIssue[] {
  const issues: FilingIssue[] = []
  if (depreciation.unregistered > 0) {
    issues.push({
      level: 'warning',
      code: 'asset_unregistered',
      message: `固定資産台帳に無い、大きな購入が${depreciation.unregistered}件あります。減価償却するものか確かめてください`,
      screen: 'assets',
    })
  }
  // 減価償却: 資産台帳の必要経費算入額と、帳簿の減価償却費⑱。
  const booked =
    buildBlueReturnStatement(db, fiscalYearId).pl.expenses.find(
      (e) => e.code === 'AOIRO.PL.EXP_DEP',
    )?.amount ?? 0
  const listed = depreciationBreakdown(db, fiscalYearId).businessAmountTotal
  if (booked !== listed) {
    const others = depreciation.outside.others.length
    const cause = others > 0 ? `。台帳から作ったのではない仕訳が${others}件あります` : ''
    issues.push({
      level: 'blocking',
      code: 'depreciation_mismatch',
      message: `減価償却費が、帳簿は${yenText(booked)}、固定資産の台帳は${yenText(listed)}で合っていません${cause}`,
      screen: 'assets',
    })
  } else if (!depreciation.upToDate) {
    const what =
      depreciation.bookedAmount === null
        ? 'の仕訳が、まだ入っていません'
        : 'の仕訳が、いまの台帳と合っていません'
    issues.push({
      level: 'warning',
      code: 'depreciation_outdated',
      message: `減価償却${what}（経費 ${yenText(depreciation.amount)}）`,
      screen: 'closing',
    })
  }
  if (!proration.upToDate) {
    const what =
      proration.bookedAmount === null
        ? 'の仕訳が、まだ入っていません'
        : 'の仕訳が、いまの経費と合っていません'
    issues.push({
      level: 'warning',
      code: 'proration_outdated',
      message: `家事按分${what}（経費から除く額 ${yenText(proration.amount)}）`,
      screen: 'closing',
    })
  }
  if (
    stock.purchases > 0 &&
    !stock.manual &&
    stock.items.every((i) => i.closing === null) &&
    !checks.includes('stock')
  ) {
    issues.push({
      level: 'warning',
      code: 'stock_missing',
      message: `仕入高が${yenText(stock.purchases)}ありますが、期末の在庫（棚卸）が入っていません`,
      screen: 'closing',
    })
  }
  if (stock.outdated) {
    issues.push({
      level: 'warning',
      code: 'stock_outdated',
      message: '棚卸の仕訳の期首の額が、いまの開始残高と合っていません',
      screen: 'closing',
    })
  }
  if (allowance && !allowance.upToDate) {
    const message =
      allowance.provided === null
        ? `${year - 1}年の貸倒引当金${yenText(allowance.carried)}を、${year}年の収入に戻していません`
        : '貸倒引当金の仕訳が、いまの売掛金の残高と合っていません'
    issues.push({ level: 'warning', code: 'allowance_outdated', message, screen: 'closing' })
  }
  // 未払計上は任意なので、入れていないだけなら知らせない。
  if (consumptionTax && consumptionTax.bookedAmount !== null && !consumptionTax.upToDate) {
    issues.push({
      level: 'warning',
      code: 'consumption_accrual_outdated',
      message: '未払に計上した消費税が、いまの計算と違います',
      screen: 'closing',
    })
  }
  return issues
}

/** 飲食料品が 1% になってからの日付で、軽減 8% のまま記帳した売上（新聞や経過措置のほかは、直し忘れ）。 */
function reducedSalesAfterCut(db: DataDb, fiscalYearId: number): { count: number; gross: number } {
  return db
    .select({ count: count(), gross: sql<number>`coalesce(sum(${journalLines.amount}), 0)` })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
    .innerJoin(taxCategories, eq(journalLines.taxCategoryId, taxCategories.id))
    .where(
      and(
        eq(journalEntries.fiscalYearId, fiscalYearId),
        eq(journalEntries.status, 'confirmed'),
        between(journalEntries.entryDate, FOOD_RATE_CUT.from, FOOD_RATE_CUT.to),
        eq(taxCategories.direction, 'sale'),
        eq(taxCategories.adjustment, 'none'),
        eq(taxCategories.rate, 8),
      ),
    )
    .get()!
}

/** 総合課税の譲渡所得の特別控除。もうけの合計がこれを超えなければ、申告に足すものは無い。 */
const CAPITAL_GAIN_DEDUCTION = 500_000

/** 売った固定資産のもうけと損。事業の所得に入らず、この帳簿では計算しないので、申告で足すものがあれば知らせる。 */
function assetSaleIssue(db: DataDb, fiscalYearId: number): FilingIssue[] {
  const year = taxYearOfFiscalYear(db, fiscalYearId)
  const kinds = assetAccounts(db)
  const sold = listFixedAssets(db, year).filter(
    (a) => a.disposal?.gain != null && a.disposal.date.startsWith(`${year}-`),
  )
  const isBuilding = (a: FixedAssetView) =>
    a.accountId !== null && kinds.get(a.accountId)?.kind === 'building'
  const total = sold
    .filter((a) => !isBuilding(a))
    .reduce((sum, a) => sum + (a.disposal?.gain ?? 0), 0)
  const message = sold.some(isBuilding)
    ? '売った建物の譲渡所得は、この帳簿では計算していません。確定申告書等作成コーナーで「土地建物等の譲渡所得」に入力してください'
    : total > CAPITAL_GAIN_DEDUCTION
      ? `固定資産を売ったもうけが${yenText(total)}あります。${CAPITAL_GAIN_DEDUCTION / 10_000}万円を超えた分は譲渡所得になるので、確定申告書等作成コーナーで「総合課税の譲渡所得」に入力してください`
      : total < 0
        ? `固定資産の売却で${yenText(-total)}の損が出ています。譲渡所得の損として、ほかの所得から引けることがあります`
        : null
  return message ? [{ level: 'warning', code: 'asset_sale', message, screen: 'assets' }] : []
}

/** 青色申告だけに認められていて、白色申告のままでは使えないもの。 */
function blueOnlyIssues(db: DataDb, fiscalYearId: number): FilingIssue[] {
  if (taxProfile(db, fiscalYearId).filingType !== 'white') return []
  const issues: FilingIssue[] = []
  const wages = accountAggregates(db, fiscalYearId).find(
    (r) => r.accountName === '専従者給与' && r.balance !== 0,
  )
  if (wages) {
    issues.push({
      level: 'warning',
      code: 'white_family_wages',
      message: `白色申告では、専従者給与（${yenText(wages.balance)}）を経費にできません。仕訳の科目を事業主貸に直して、代わりに、決算書の画面で事業専従者の人数を入れてください`,
      screen: 'trial',
      ledger: { accountId: wages.accountId, subAccountId: null },
    })
  }
  const year = taxYearOfFiscalYear(db, fiscalYearId)
  const special = listFixedAssets(db, year).filter(
    (a) =>
      a.depreciationMethod === 'minor_special' &&
      a.current !== null &&
      a.current.depreciationAmount > 0,
  )
  if (special.length > 0) {
    issues.push({
      level: 'warning',
      code: 'white_minor_special',
      message: `白色申告では、少額減価償却資産の特例（${special.length}件）を使えません。固定資産の画面で、償却のしかたを直してください`,
      screen: 'assets',
    })
  }
  return issues
}

/** 申告書の計算に使う設定と入力。 */
function taxInputIssues(db: DataDb, fiscalYearId: number): FilingIssue[] {
  const issues: FilingIssue[] = blueOnlyIssues(db, fiscalYearId)
  // e-Tax の設定だけで控除額が上がる場合に知らせる（優良な電子帳簿は届出が前提なので、満たしていないことを不備として扱わない）。
  const summary = buildBlueReturnSummary(db, fiscalYearId)
  if (!summary.eTax && summary.upgrade) {
    issues.push({
      level: 'warning',
      code: 'blue65_unset',
      message: `青色申告特別控除が${summary.deductionLimit / 10_000}万円の設定です。期限までに e-Tax で提出するなら${summary.upgrade.limit / 10_000}万円になります`,
      screen: 'statement',
    })
  }

  const consumption = buildConsumptionTaxReturn(db, fiscalYearId)
  if (consumption.methodProblem)
    issues.push({
      level: 'warning',
      code: 'tax_method_unusable',
      message: consumption.methodProblem,
      screen: 'tax',
    })
  if (consumption.calc) {
    const { calc, alternative } = consumption
    if (alternative && alternative.payable < calc.payable) {
      issues.push({
        level: 'warning',
        code: 'tax_method_cheaper',
        message: `消費税は、${METHOD_NAME[alternative.method]}なら${yenText(alternative.payable)}で、いまの${METHOD_NAME[calc.method]}の計算より${yenText(calc.payable - alternative.payable)}少なくなります`,
        screen: 'tax',
      })
    }
    if (calc.method === 'simplified' && !consumption.businessCategorySet) {
      issues.push({
        level: 'warning',
        code: 'tax_category_default',
        message: '消費税の事業区分が未設定のため、第5種（みなし仕入率50%）で計算しています',
        screen: 'settings',
      })
    }
    const old = reducedSalesAfterCut(db, fiscalYearId)
    if (old.count > 0) {
      issues.push({
        level: 'warning',
        code: 'food_rate_unchanged',
        message: `2027年4月からの売上に、軽減8%のものが${old.count}件（${yenText(old.gross)}）あります。飲食料品なら税率は1%です`,
        screen: 'journal',
      })
    }
    if (consumption.basePeriod.sales == null) {
      issues.push({
        level: 'warning',
        code: 'base_period_sales_missing',
        message: `消費税の申告書に書く、${consumption.basePeriod.year}年分の課税売上高（基準期間）が未入力です`,
        screen: 'tax',
      })
    }
  } else if (consumption.taxMethod !== 'exempt') {
    // 免税なら申告が要らないので知らせない。
    issues.push({
      level: 'warning',
      code: 'consumption_not_supported',
      message:
        '一般課税の設定なので、消費税の申告額は計算していません（入力する値にも含まれません）',
      screen: 'tax',
    })
  }

  const incomeTax = buildIncomeTaxReturn(db, fiscalYearId)
  const {
    deductions,
    payments,
    otherIncome,
    losses,
    incomeDetail,
    familyOverlap: overlap,
  } = incomeTax
  issues.push(
    ...withholdingIssues(incomeTax, requireFiscalYear(db, fiscalYearId).endDate < localToday()),
  )
  const unnamed = incomeDetail.find((d) => d.payerName === null)
  if (unnamed) {
    issues.push({
      level: 'warning',
      code: 'payer_missing',
      message: `源泉徴収された売上のうち${yenText(unnamed.revenue)}は、売上先が分かりません。申告書に、支払者の名前を書く欄があります`,
      screen: 'incometax',
    })
  }
  if (overlap && (overlap.certain || !overlap.confirmed)) {
    issues.push({
      level: 'warning',
      code: 'family_double',
      message: `事業専従者にした家族は、${overlap.deductions.join('・')}の対象になりません。${overlap.certain ? '控除を外してください' : '同じ人なら、控除を外してください'}`,
      screen: 'incometax',
    })
  }
  const claimed = (key: string) => deductions.some((d) => d.key === key && d.amount > 0)
  // 証明書の区分や寄附先が要るので自動では入れない控除。帳簿に支払いがあるのに入っていなければ知らせる。
  const unclaimed = payments.filter(
    (p) => (p.box === 'lifeInsurance' || p.box === 'donation') && !claimed(p.box),
  )
  if (unclaimed.length > 0) {
    issues.push({
      level: 'warning',
      code: 'deduction_unclaimed',
      message: `帳簿に${unclaimed.map((p) => `${p.name} ${yenText(p.amount)}`).join('・')}の支払いがありますが、所得控除に入っていません`,
      screen: 'incometax',
    })
  } else if (deductions.every((d) => d.key === 'basic' || d.amount === 0)) {
    issues.push({
      level: 'warning',
      code: 'deduction_inputs_missing',
      message:
        '所得控除が、基礎控除しか入っていません。社会保険料や生命保険料などを払っていれば入れてください',
      screen: 'incometax',
    })
  }
  const uneven = unevenPrepaid(incomeTax)
  if (uneven !== null) {
    issues.push({
      level: 'warning',
      code: 'prepaid_uneven',
      message: `帳簿の予定納税${yenText(uneven)}に、100円未満の端数があります。決済手数料などが混ざっていないかを確かめて、税務署の通知書の額を入れてください`,
      screen: 'incometax',
    })
  }
  if (otherIncome) {
    issues.push({
      level: 'warning',
      code: 'other_income',
      message:
        '事業と給与のほかにも所得があります。税額に入っていないので、作成コーナーでその所得を足してください',
      screen: 'incometax',
    })
  }
  // 税金が 0 円だと、出さなくてよいと思いやすい。
  if (losses.next > 0) {
    issues.push({
      level: 'warning',
      code: 'loss_to_carry',
      message: `翌年へ繰り越せる赤字が${yenText(losses.next)}あります。税金が0円でも、申告しないと繰り越せません`,
      screen: 'incometax',
    })
  }
  const profile = getBusinessSettings(db)
  const blank = [
    ['氏名', profile.ownerName],
    ['住所', profile.address],
    ['税務署', profile.taxOffice],
  ].flatMap(([label, value]) => (value ? [] : [label]))
  if (blank.length > 0) {
    issues.push({
      level: 'warning',
      code: 'profile_incomplete',
      message: `申告書に書く${blank.join('・')}が、事業者の設定に入っていません`,
      screen: 'settings',
    })
  }
  return issues
}

/** 申告で差し引けるのに、まだ入っていない源泉徴収。入金待ちの分は、年が終わるまでは知らせない。 */
function withholdingIssues(
  { year, unmarkedWithholding: unmarked, expectedWithholding: expected }: IncomeTaxReturn,
  ended: boolean,
): FilingIssue[] {
  const total = (rows: readonly { amount: number }[]) => rows.reduce((sum, r) => sum + r.amount, 0)
  const issues: FilingIssue[] = []
  if (unmarked.length > 0) {
    issues.push({
      level: 'warning',
      code: 'withholding_unmarked',
      message: `源泉徴収とみられる${yenText(total(unmarked))}が、「源泉所得税」に入っていません。このままでは、税額から差し引かれません`,
      screen: 'incometax',
    })
  }
  if (ended && expected.length > 0) {
    issues.push({
      level: 'warning',
      code: 'withholding_to_come',
      message: `${year}年の売上で入金を待っている分から、源泉徴収${yenText(total(expected.map((e) => ({ amount: e.withholding }))))}が引かれるはずです。入金を取り込むか、売上の仕訳に入れると、税額から差し引けます`,
      screen: 'incometax',
    })
  }
  return issues
}

/** 入力指示書。組成は tax-return の organ と同一（金額は構造上一致する）。 */
export function buildFilingSheet(db: DataDb, fiscalYearId: number): FilingInstructionSheet {
  const consumption = buildConsumptionTaxReturn(db, fiscalYearId)
  return buildFilingInstructionSheet({
    fiscalYearId,
    year: taxYearOfFiscalYear(db, fiscalYearId),
    blueStatement: buildBlueStatementReport(db, fiscalYearId),
    incomeTax: buildIncomeTaxReturn(db, fiscalYearId),
    consumption,
    taxableSales: collectTaxableSales(db, fiscalYearId, consumption.businessCategory),
    profile: getBusinessSettings(db),
  })
}
