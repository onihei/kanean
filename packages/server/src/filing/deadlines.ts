import type { HomeFiling } from '@kanean/shared'
import { filingDeadline, taxYearOf } from '@kanean/core'
import { isFiledElsewhere } from '../closing/checks.js'
import type { DataDb } from '../db/router.js'
import type { FiscalYearRow } from '../db/lookups.js'
import { filedTaxes } from './filed.js'
import { filedDifference } from './records.js'

/**
 * この年度の申告の期限と、提出の記録があるか。提出した後に帳簿が変わっていれば、税額の違いも返す。
 * 前の会計ソフトで申告を済ませた年度は、記録が無くても済んだものとする。
 */
export function filingState(db: DataDb, fiscalYear: FiscalYearRow): HomeFiling {
  const year = taxYearOf(fiscalYear.startDate)
  const filed = filedTaxes(db, fiscalYear)
  const elsewhere = isFiledElsewhere(fiscalYear)
  const of = (tax: 'income_tax' | 'consumption') => ({
    due: filingDeadline(year, tax),
    filed: filed(tax),
    difference: elsewhere ? null : filedDifference(db, fiscalYear.id, tax),
  })
  return {
    year,
    closed: fiscalYear.status === 'closed',
    incomeTax: of('income_tax'),
    consumption: fiscalYear.taxMethod === 'exempt' ? null : of('consumption'),
  }
}
