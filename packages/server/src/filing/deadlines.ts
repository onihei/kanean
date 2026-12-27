import type { HomeFiling } from '@kanean/shared'
import { eq } from 'drizzle-orm'
import { filingDeadline, taxYearOf } from '@kanean/core'
import { isFiledElsewhere } from '../closing/checks.js'
import type { DataDb } from '../db/router.js'
import { filingRecords } from '../db/data/schema.js'
import type { FiscalYearRow } from '../db/lookups.js'
import { filedDifference } from './records.js'

/**
 * この年度の申告の期限と、提出の記録があるか。提出した後に帳簿が変わっていれば、税額の違いも返す。
 * 前の会計ソフトで申告を済ませた年度は、記録が無くても済んだものとする。
 */
export function filingState(db: DataDb, fiscalYear: FiscalYearRow): HomeFiling {
  const year = taxYearOf(fiscalYear.startDate)
  const filed = db
    .select({ taxKind: filingRecords.taxKind })
    .from(filingRecords)
    .where(eq(filingRecords.fiscalYearId, fiscalYear.id))
    .all()
  const elsewhere = isFiledElsewhere(fiscalYear)
  const of = (tax: 'income_tax' | 'consumption') => ({
    due: filingDeadline(year, tax),
    filed: elsewhere || filed.some((r) => r.taxKind === tax),
    difference: elsewhere ? null : filedDifference(db, fiscalYear.id, tax),
  })
  return {
    year,
    incomeTax: of('income_tax'),
    consumption: fiscalYear.taxMethod === 'exempt' ? null : of('consumption'),
  }
}
