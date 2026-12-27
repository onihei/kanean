import { Hono } from 'hono'
import type { GeneralLedger, Period, SubLedger } from '@kanean/shared'
import type { DbRouter, DataDb } from '../../db/router.js'
import { taxYearOfFiscalYear } from '../../db/lookups.js'
import { listFixedAssets } from '../../fixedAssets/register.js'
import type { BookVariables } from '../../books/middleware.js'
import { listEntries } from '../../journal/entries.js'
import {
  trialBalance,
  profitAndLoss,
  balanceSheet,
  generalLedger,
  ledgerWithoutSub,
  subLedger,
  monthlyTrend,
  taxSalesSummary,
  departmentTrialBalance,
  departmentProfitAndLoss,
  taxExcludedProfitAndLoss,
  comparativeTrialBalance,
  comparativeProfitAndLoss,
  comparativeBalanceSheet,
} from '../../reports/reports.js'
import { buildBlueReturnStatement } from '../../reports/blueReturnStatement.js'
import {
  depreciationBreakdown,
  salaryBreakdown,
  rentBreakdown,
  senjuBreakdown,
  monthlySalesPurchase,
} from '../../reports/breakdowns.js'
import {
  assetRegisterCsv,
  trialBalanceCsv,
  profitAndLossCsv,
  balanceSheetCsv,
  ledgerCsv,
  journalCsv,
  monthlyTrendCsv,
  taxSalesCsv,
  departmentTrialBalanceCsv,
  departmentProfitAndLossCsv,
  taxExcludedProfitAndLossCsv,
  comparativeTrialBalanceCsv,
  comparativeProfitAndLossCsv,
  comparativeBalanceSheetCsv,
} from '../../reports/csv.js'
import { DomainError } from '../errors.js'
import {
  bookHelpers,
  compareToYear,
  csvResponse,
  intParam,
  parseEntriesFilter,
  type YearContext,
} from '../helpers.js'

/**
 * 帳票ルート（試算表・PL/BS・元帳・前期比較と、その CSV 出力）。
 * issue #114 で api.ts から分割（ハンドラは逐語移動・挙動不変）。
 * /reports/reconciliation は取込ドメイン（突合）なので imports 側にある。
 */
export function reportsRoutes(router: DbRouter): Hono<{ Variables: BookVariables }> {
  const app = new Hono<{ Variables: BookVariables }>()
  const { withYearOrNull, requireYear } = bookHelpers(router)
  /** ?from=&to=（どちらも省略可）。 */
  const periodOf = (c: YearContext) => ({
    from: c.req.query('from') ?? null,
    to: c.req.query('to') ?? null,
  })

  app.get('/reports/trial-balance', (c) =>
    c.json({ report: withYearOrNull(c, (db, fyId) => trialBalance(db, fyId, periodOf(c))) }),
  )
  app.get('/reports/pl', (c) =>
    c.json({ report: withYearOrNull(c, (db, fyId) => profitAndLoss(db, fyId, periodOf(c))) }),
  )
  app.get('/reports/bs', (c) =>
    c.json({ report: withYearOrNull(c, (db, fyId) => balanceSheet(db, fyId, c.req.query('to'))) }),
  )
  // 青色申告決算書（損益ページ）の様式ボックス（AOIRO.PL.*。3段集計の最終段・form-mapping §1.1）。
  app.get('/reports/blue-statement', (c) =>
    c.json({ report: withYearOrNull(c, (db, fyId) => buildBlueReturnStatement(db, fyId)) }),
  )
  // 青色決算書 内訳ページ（form-mapping §1.3〜§1.7。各合計は損益の対応行に連動）。
  app.get('/reports/breakdown/depreciation', (c) =>
    c.json({ report: withYearOrNull(c, (db, fyId) => depreciationBreakdown(db, fyId)) }),
  )
  app.get('/reports/breakdown/salary', (c) =>
    c.json({ report: withYearOrNull(c, (db, fyId) => salaryBreakdown(db, fyId)) }),
  )
  app.get('/reports/breakdown/rent', (c) =>
    c.json({ report: withYearOrNull(c, (db, fyId) => rentBreakdown(db, fyId)) }),
  )
  app.get('/reports/breakdown/senju', (c) =>
    c.json({ report: withYearOrNull(c, (db, fyId) => senjuBreakdown(db, fyId)) }),
  )
  app.get('/reports/breakdown/monthly-sales-purchase', (c) =>
    c.json({ report: withYearOrNull(c, (db, fyId) => monthlySalesPurchase(db, fyId)) }),
  )
  app.get('/reports/monthly-trend', (c) =>
    c.json({ report: withYearOrNull(c, (db, fyId) => monthlyTrend(db, fyId)) }),
  )
  app.get('/reports/tax-sales', (c) =>
    c.json({ report: withYearOrNull(c, (db, fyId) => taxSalesSummary(db, fyId)) }),
  )
  app.get('/reports/tax-excluded-pl', (c) =>
    c.json({
      report: withYearOrNull(c, (db, fyId) => taxExcludedProfitAndLoss(db, fyId, periodOf(c))),
    }),
  )

  app.get('/reports/department-trial-balance', (c) =>
    c.json({
      report: withYearOrNull(c, (db, fyId) => departmentTrialBalance(db, fyId, periodOf(c))),
    }),
  )
  app.get('/reports/department-pl', (c) =>
    c.json({
      report: withYearOrNull(c, (db, fyId) => departmentProfitAndLoss(db, fyId, periodOf(c))),
    }),
  )
  /** 総勘定元帳。?sub=none なら、補助科目を付けずに入れた分だけ。 */
  const ledgerOf = (db: DataDb, fyId: number, accountId: number, c: YearContext) =>
    (c.req.query('sub') === 'none' ? ledgerWithoutSub : generalLedger)(
      db,
      fyId,
      accountId,
      periodOf(c),
    )
  app.get('/reports/ledger/:accountId', (c) => {
    const accountId = intParam(c, 'accountId')
    if (accountId == null) return c.json({ error: 'id が不正' }, 400)
    return c.json({ report: withYearOrNull(c, (db, fyId) => ledgerOf(db, fyId, accountId, c)) })
  })
  app.get('/reports/sub-ledger/:subAccountId', (c) => {
    const subAccountId = intParam(c, 'subAccountId')
    if (subAccountId == null) return c.json({ error: 'id が不正' }, 400)
    return c.json({
      report: withYearOrNull(c, (db, fyId) => subLedger(db, fyId, subAccountId, periodOf(c))),
    })
  })

  // 前期比較（当期＝選んだ年度。?compareTo= で比べる年度を指定。省略時は前期。?from=&to= は前期も同じ月日で集計）。
  const comparison = <T>(
    path: string,
    build: (
      db: DataDb,
      fyId: number,
      priorFyId: number | null,
      period: Period,
      c: YearContext,
    ) => T,
  ): void => {
    app.get(path, (c) =>
      c.json({
        report: withYearOrNull(c, (db, fyId) =>
          build(db, fyId, compareToYear(db, fyId, c.req.query('compareTo')), periodOf(c), c),
        ),
      }),
    )
  }
  /** ?tax=excluded なら、消費税を抜いた額で比べる。 */
  const taxExcluded = (c: YearContext): boolean => c.req.query('tax') === 'excluded'
  comparison('/reports/comparison/trial-balance', comparativeTrialBalance)
  comparison('/reports/comparison/pl', (db, fyId, priorFyId, period, c) =>
    comparativeProfitAndLoss(db, fyId, priorFyId, period, taxExcluded(c)),
  )
  comparison('/reports/comparison/bs', comparativeBalanceSheet)

  // 帳票 CSV 出力（F-BOK-4・RFC4180・UTF-8 BOM・Content-Disposition）。
  // 14ルートが完全同型の定型だったためテーブル駆動で登録する（B6=#118）。
  // - filename は元帳系のみ結果依存の動的名（(r) => string）
  // - ルートパラメータ不正は DomainError('id が不正') を投げれば onError が従来と同じ 400 {error} にする（#115）
  type CsvCtx = YearContext & { req: { param: (name: string) => string | undefined } }
  const csvReport = <T extends object>(
    path: string,
    filename: string | ((r: T) => string),
    build: (db: DataDb, fyId: number, c: CsvCtx) => T,
    toCsv: (r: T, c: CsvCtx) => string,
  ): void => {
    app.get(path, (c) => {
      const { db, fyId } = requireYear(c)
      const r = build(db, fyId, c)
      return csvResponse(c, typeof filename === 'function' ? filename(r) : filename, toCsv(r, c))
    })
  }

  csvReport(
    '/reports/journal.csv',
    '仕訳帳.csv',
    (db, fyId, c) =>
      listEntries(
        db,
        fyId,
        parseEntriesFilter((k) => c.req.query(k)),
      ),
    journalCsv,
  )
  /** 年度の一部だけを出すか。 */
  const isPart = (c: CsvCtx): boolean => Boolean(c.req.query('from') || c.req.query('to'))
  /** ?subs=1 なら、補助科目ごとの内訳も付ける。 */
  const withSubs = (c: CsvCtx): boolean => c.req.query('subs') === '1'
  csvReport(
    '/reports/trial-balance.csv',
    '試算表.csv',
    (db, fyId, c) => trialBalance(db, fyId, periodOf(c)),
    (r, c) => trialBalanceCsv(r, withSubs(c)),
  )
  csvReport(
    '/reports/pl.csv',
    '損益計算書.csv',
    (db, fyId, c) => profitAndLoss(db, fyId, periodOf(c)),
    profitAndLossCsv,
  )
  csvReport(
    '/reports/bs.csv',
    '貸借対照表.csv',
    (db, fyId, c) => balanceSheet(db, fyId, c.req.query('to')),
    balanceSheetCsv,
  )
  csvReport('/reports/monthly-trend.csv', '月次推移表.csv', monthlyTrend, monthlyTrendCsv)
  csvReport(
    '/reports/fixed-assets.csv',
    (r) => `固定資産台帳_${r.year}.csv`,
    (db, fyId) => {
      const year = taxYearOfFiscalYear(db, fyId)
      return { year, assets: listFixedAssets(db, year) }
    },
    assetRegisterCsv,
  )
  csvReport('/reports/tax-sales.csv', '消費税集計.csv', taxSalesSummary, taxSalesCsv)
  csvReport(
    '/reports/tax-excluded-pl.csv',
    '税抜損益計算書.csv',
    (db, fyId, c) => taxExcludedProfitAndLoss(db, fyId, periodOf(c)),
    taxExcludedProfitAndLossCsv,
  )
  csvReport(
    '/reports/department-trial-balance.csv',
    '部門別試算表.csv',
    (db, fyId, c) => departmentTrialBalance(db, fyId, periodOf(c)),
    departmentTrialBalanceCsv,
  )
  csvReport(
    '/reports/department-pl.csv',
    '部門別損益計算書.csv',
    (db, fyId, c) => departmentProfitAndLoss(db, fyId, periodOf(c)),
    departmentProfitAndLossCsv,
  )
  csvReport<GeneralLedger | SubLedger>(
    '/reports/ledger/:accountId/csv',
    (r) => `総勘定元帳_${r.accountName}.csv`,
    (db, fyId, c) => {
      const accountId = intParam(c, 'accountId')
      if (accountId == null) throw new DomainError('id が不正')
      return ledgerOf(db, fyId, accountId, c)
    },
    (r, c) => ledgerCsv(r, isPart(c)),
  )
  csvReport<SubLedger>(
    '/reports/sub-ledger/:subAccountId/csv',
    (r) => `補助元帳_${r.accountName}_${r.subAccountName}.csv`,
    (db, fyId, c) => {
      const subAccountId = intParam(c, 'subAccountId')
      if (subAccountId == null) throw new DomainError('id が不正')
      return subLedger(db, fyId, subAccountId, periodOf(c))
    },
    (r, c) => ledgerCsv(r, isPart(c)),
  )

  const compareTo = (db: DataDb, fyId: number, c: CsvCtx) =>
    compareToYear(db, fyId, c.req.query('compareTo'))
  csvReport(
    '/reports/comparison/trial-balance.csv',
    '試算表_前期比較.csv',
    (db, fyId, c) => comparativeTrialBalance(db, fyId, compareTo(db, fyId, c), periodOf(c)),
    (r, c) => comparativeTrialBalanceCsv(r, withSubs(c)),
  )
  csvReport(
    '/reports/comparison/pl.csv',
    '損益計算書_前期比較.csv',
    (db, fyId, c) =>
      comparativeProfitAndLoss(db, fyId, compareTo(db, fyId, c), periodOf(c), taxExcluded(c)),
    comparativeProfitAndLossCsv,
  )
  csvReport(
    '/reports/comparison/bs.csv',
    '貸借対照表_前期比較.csv',
    (db, fyId, c) => comparativeBalanceSheet(db, fyId, compareTo(db, fyId, c), periodOf(c)),
    comparativeBalanceSheetCsv,
  )

  return app
}
