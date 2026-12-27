import { eq } from 'drizzle-orm'
import type { FilingTaxKind } from '@kanean/shared'
import { isFiledElsewhere } from '../closing/checks.js'
import { filingRecords } from '../db/data/schema.js'
import type { FiscalYearRow } from '../db/lookups.js'
import type { DataDb } from '../db/router.js'

/** その年度の申告を済ませたか。前の会計ソフトで申告を済ませた年度は、記録が無くても済んだものとする。 */
export function filedTaxes(db: DataDb, fiscalYear: FiscalYearRow): (tax: FilingTaxKind) => boolean {
  const filed = new Set(
    db
      .select({ tax: filingRecords.taxKind })
      .from(filingRecords)
      .where(eq(filingRecords.fiscalYearId, fiscalYear.id))
      .all()
      .map((r) => r.tax),
  )
  return (tax) => isFiledElsewhere(fiscalYear) || filed.has(tax)
}
