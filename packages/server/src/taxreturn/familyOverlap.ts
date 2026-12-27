import type {
  DeductionBox,
  DeductionKey,
  FamilyOverlap,
  TaxReturnInputsPatch,
} from '@kanean/shared'
import { checksOf } from '../closing/checks.js'
import type { DataDb } from '../db/router.js'
import { requireFiscalYear } from '../db/lookups.js'
import { senjuBreakdown } from '../reports/breakdowns.js'
import { buildBlueReturnSummary } from './blueReturn.js'

const RELATIVES = ['dependents', 'specificRelatives'] as const satisfies readonly DeductionKey[]
const FAMILY = ['spouse', ...RELATIVES] as const

/** 事業専従者にした家族と、配偶者・扶養の控除が両方あるか（所得税法2条1項33号・34号。No.1191）。 */
export function familyOverlap(
  db: DataDb,
  fiscalYearId: number,
  deductions: readonly DeductionBox[],
): FamilyOverlap | null {
  const used = (keys: readonly DeductionKey[]) =>
    deductions.filter((d) => keys.includes(d.key) && d.amount > 0)
  const { filingType, familyWorkers } = buildBlueReturnSummary(db, fiscalYearId)
  const white = filingType === 'white'
  // 白色申告は、配偶者かどうかを聞いているので、続柄の違う控除とは重ならない。
  const both = white
    ? [
        ...(familyWorkers.spouse ? used(['spouse']) : []),
        ...(familyWorkers.others > 0 ? used(RELATIVES) : []),
      ]
    : senjuBreakdown(db, fiscalYearId).total !== 0
      ? used(FAMILY)
      : []
  if (both.length === 0) return null
  return {
    deductions: both.map((d) => d.label),
    certain: white && familyWorkers.spouse && both.some((d) => d.key === 'spouse'),
    confirmed: checksOf(requireFiscalYear(db, fiscalYearId)).includes('family'),
  }
}

/** 家族の控除か事業専従者を変えたか。変えたら、「別の人だ」と確かめた印は消す。 */
export const changesFamily = ({
  worksheet,
  familyWorkers,
  ...amounts
}: TaxReturnInputsPatch): boolean =>
  familyWorkers !== undefined ||
  FAMILY.some((key) => amounts[key] !== undefined || worksheet?.[key] !== undefined)
