import { CLOSING_CHECKS, type ClosingCheck } from '@kanean/shared'
import { eq } from 'drizzle-orm'
import type { DataDb, DataTx } from '../db/router.js'
import { fiscalYears } from '../db/data/schema.js'
import { requireFiscalYear, type FiscalYearRow } from '../db/lookups.js'

/** 帳簿からは判断できず、利用者が「確かめた」と付けた印。 */
export const checksOf = (year: Pick<FiscalYearRow, 'closingChecks'>): ClosingCheck[] =>
  CLOSING_CHECKS.filter((c) => year.closingChecks.includes(c))

/** この年分の決算と申告を、前の会計ソフトで済ませてあるか。この帳簿では、決算の仕訳も申告の案内も出さない。 */
export const isFiledElsewhere = (year: Pick<FiscalYearRow, 'closingChecks'>): boolean =>
  checksOf(year).includes('elsewhere')

/** 「確かめた」の印を付ける・外す。 */
export function setClosingCheck(
  db: DataDb | DataTx,
  fiscalYearId: number,
  check: ClosingCheck,
  done: boolean,
): void {
  if (!CLOSING_CHECKS.includes(check)) throw new Error('決算の手順に無い項目です')
  const checks = checksOf(requireFiscalYear(db, fiscalYearId)).filter((c) => c !== check)
  db.update(fiscalYears)
    .set({ closingChecks: done ? [...checks, check] : checks })
    .where(eq(fiscalYears.id, fiscalYearId))
    .run()
}
