import type { ClosingStatus, OpenItem } from '@kanean/shared'
import { and, asc, between, eq, max, sql } from 'drizzle-orm'
import { yen } from '@kanean/shared'
import type { DataDb } from '../db/router.js'
import { fiscalYears, importBatches, rawTransactions } from '../db/data/schema.js'
import { localToday, requireFiscalYear, type FiscalYearRow } from '../db/lookups.js'
import { invoiceGaps } from '../documents/receivables.js'
import { assetAccountChecks, purchaseCandidates } from '../fixedAssets/books.js'
import { depreciationState } from '../fixedAssets/posting.js'
import { reconcileBalances } from '../import/reconcile.js'
import { countEntries } from '../journal/confirm.js'
import { getBusinessSettings } from '../masters/businessSettings.js'
import { listServices } from '../masters/services.js'
import { prorationState } from '../proration/proration.js'
import { accountAggregates, balanceSheet } from '../reports/reports.js'
import { filingState } from '../filing/deadlines.js'
import { allowanceState } from './allowance.js'
import { checksOf } from './checks.js'
import { consumptionAccrualState } from './consumptionTax.js'
import { missingPayments } from './monthlyPayments.js'
import { oddBalances } from './oddBalances.js'
import { hasFirstOpening } from './openingBalances.js'
import { stockState } from './stock.js'

export const SUSPENSE = '未確定勘定'
/** 期末に残っていたら、相手と時期を確かめる科目の分類。 */
const RECEIVABLES = ['売上債権', 'その他流動資産']
const PAYABLES = ['仕入債務', 'その他流動負債']
/** 決算の手順が別に扱うもの・残っていて当たり前のもの。 */
const NOT_OPEN_ITEMS = [
  '仮払消費税',
  '仮受消費税',
  '未払消費税',
  '貸倒引当金',
  '貸付金',
  '借入金',
  '保証金・敷金',
]

/** 決算の手順に出す、この年度の状態。 */
export function closingStatus(db: DataDb, fiscalYearId: number): ClosingStatus {
  const year = requireFiscalYear(db, fiscalYearId)
  const balances = accountAggregates(db, fiscalYearId)
  const suspense = balances.find((r) => r.accountName === SUSPENSE && r.balance !== 0)
  return {
    entries: {
      confirmed: countEntries(db, [year.id], 'confirmed'),
      drafts: countEntries(db, [year.id], 'draft'),
      unbookedRows: countUnbookedRows(db, year.startDate, year.endDate),
      suspense: suspense ? { accountId: suspense.accountId, amount: suspense.balance } : null,
    },
    balances: accountBalanceCheck(db, year),
    missingPayments: missingPayments(db, year),
    oddBalances: oddBalances(db, fiscalYearId),
    invoiceGaps: invoiceGaps(db, fiscalYearId),
    openItems: balances.flatMap((r): OpenItem[] => {
      const kind = RECEIVABLES.includes(r.categoryName)
        ? 'receivable'
        : PAYABLES.includes(r.categoryName)
          ? 'payable'
          : null
      return kind && r.balance !== 0 && !NOT_OPEN_ITEMS.includes(r.accountName)
        ? [{ accountId: r.accountId, name: r.accountName, kind, balance: r.balance }]
        : []
    }),
    stock: stockState(db, fiscalYearId),
    depreciation: {
      ...depreciationState(db, fiscalYearId),
      unregistered: purchaseCandidates(db, fiscalYearId).length,
      differing: assetAccountChecks(db, fiscalYearId)
        .filter((c) => Math.abs(c.books - c.register) > c.slack)
        .map((c) => c.accountName),
    },
    proration: prorationState(db, fiscalYearId),
    allowance: allowanceState(db, fiscalYearId),
    consumptionTax: consumptionAccrualState(db, fiscalYearId),
    opening: openingState(db, year),
    checks: checksOf(year),
    balanced: balanceSheet(db, fiscalYearId).balanced,
    filing: filingState(db, year),
  }
}

/** 開始残高を入れてあるか。人が入れるのはいちばん古い年度だけで、その年に始めたのなら入れるものが無くてよい。 */
export function openingState(db: DataDb, year: FiscalYearRow): ClosingStatus['opening'] {
  const first = db
    .select({ id: fiscalYears.id })
    .from(fiscalYears)
    .orderBy(asc(fiscalYears.startDate))
    .limit(1)
    .get()
  if (first?.id !== year.id) return 'carried'
  if (hasFirstOpening(db)) return 'entered'
  const { openedOn } = getBusinessSettings(db)
  const opened = openedOn !== null && openedOn > year.startDate && openedOn <= year.endDate
  return opened || checksOf(year).includes('noOpening') ? 'none' : 'missing'
}

/** 期間内の、仕訳になっていない取込明細。 */
export function countUnbookedRows(db: DataDb, from: string, to: string): number {
  return db
    .select({ n: sql<number>`count(*)` })
    .from(rawTransactions)
    .where(and(eq(rawTransactions.status, 'pending'), between(rawTransactions.txnDate, from, to)))
    .all()[0].n
}

/**
 * 明細の残高と帳簿の残高を比べた口座の数と、合わなかった口座、明細が年末まで届いていない口座。
 * 最後の明細が12月の途中でも、年が明けてから取り込んでいれば、そのあとの取引は無かったとみる。
 */
export function accountBalanceCheck(db: DataDb, year: FiscalYearRow): ClosingStatus['balances'] {
  const names = new Map(listServices(db).map((s) => [s.subAccountId, s.name]))
  const { accounts } = reconcileBalances(db, year)
  const labelOf = (a: (typeof accounts)[number]): string =>
    (a.subAccountId !== null && names.get(a.subAccountId)) || a.label
  const importedAfter = new Set(
    db
      .select({ ref: importBatches.accountRef, at: max(importBatches.importedAt) })
      .from(importBatches)
      .groupBy(importBatches.accountRef)
      .all()
      .flatMap((b) => (b.at !== null && localToday(new Date(b.at)) > year.endDate ? [b.ref] : [])),
  )
  return {
    checked: accounts.length,
    unbalanced: accounts
      .filter((a) => a.differences.length > 0 || a.gaps.length > 0)
      .map((a) => ({
        label: labelOf(a),
        difference: yen(a.bookBalance === null ? 0 : a.lastBalance - a.bookBalance - a.draftAmount),
        gaps: a.gaps.length,
      })),
    short: accounts
      .filter(
        (a) =>
          a.subAccountId !== null && a.lastDate < year.endDate && !importedAfter.has(a.accountRef),
      )
      .map((a) => ({ label: labelOf(a), lastDate: a.lastDate })),
  }
}
