import type { BlueStatementReport } from '@kanean/shared'
import { eq } from 'drizzle-orm'
import type { DataDb } from '../db/router.js'
import { taxReturnInputs } from '../db/data/schema.js'
import { requireFiscalYear } from '../db/lookups.js'
import { businessPeriod } from '../masters/businessSettings.js'
import { buildBlueBalanceSheet } from '../reports/blueBalanceSheet.js'
import { buildBlueReturnStatement } from '../reports/blueReturnStatement.js'
import {
  depreciationBreakdown,
  interestBreakdown,
  monthlySalesPurchase,
  partnerBreakdown,
  professionalFees,
  rentBreakdown,
  reserveAllowanceCalc,
  salaryBreakdown,
  senjuBreakdown,
} from '../reports/breakdowns.js'
import { buildBlueReturnSummary } from './blueReturn.js'

/** 青色申告決算書（4ページ分）のデータ。画面・入力指示書・様式 PDF はすべてこれを使う。 */
export function buildBlueStatementReport(db: DataDb, fiscalYearId: number): BlueStatementReport {
  const summary = buildBlueReturnSummary(db, fiscalYearId)
  // 収支内訳書では、家事消費と雑収入を売上と別の行に書く。
  const ofSales = { salesOnly: summary.filingType === 'white' }
  return {
    period: businessPeriod(db, requireFiscalYear(db, fiscalYearId)),
    pl: buildBlueReturnStatement(db, fiscalYearId).pl,
    balanceSheet: buildBlueBalanceSheet(db, fiscalYearId),
    summary,
    monthly: monthlySalesPurchase(db, fiscalYearId, ofSales),
    salary: salaryBreakdown(db, fiscalYearId),
    senju: senjuBreakdown(db, fiscalYearId),
    rent: rentBreakdown(db, fiscalYearId),
    interest: interestBreakdown(db, fiscalYearId),
    professionalFees: professionalFees(db, fiscalYearId),
    specialNotes:
      db
        .select({ text: taxReturnInputs.specialNotes })
        .from(taxReturnInputs)
        .where(eq(taxReturnInputs.fiscalYearId, fiscalYearId))
        .get()?.text ?? null,
    salesPartners: partnerBreakdown(db, fiscalYearId, 'sales', ofSales),
    purchasePartners: partnerBreakdown(db, fiscalYearId, 'purchase'),
    depreciation: depreciationBreakdown(db, fiscalYearId),
    reserveAllowance: reserveAllowanceCalc(db, fiscalYearId),
  }
}
