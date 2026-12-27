import { type TaxProfile, type TaxProfilePatch, isDate } from '@kanean/shared'
import { asc, eq } from 'drizzle-orm'
import type { DataDb } from '../db/router.js'
import { fiscalYears } from '../db/data/schema.js'
import { requireFiscalYear, type FiscalYearRow } from '../db/lookups.js'

/**
 * 年度の申告のしかた（青色か白色か・消費税の計算方法など）。
 *
 * どれも年分ごとに決まる。帳簿に1つだけ持つと、今年から課税事業者になった人が設定を変えたときに、
 * もう出した前の年の申告まで変わってしまう。そのため年度が持ち、次の年度は前の年度と同じ内容で始める。
 */

/** 年度の行から、申告のしかただけを取り出す。 */
export const profileOf = (year: FiscalYearRow): TaxProfile => ({
  filingType: year.filingType,
  blueDeductionETax: year.blueDeductionETax,
  blueQualifiedBooks: year.blueQualifiedBooks,
  taxMethod: year.taxMethod,
  taxBusinessCategory: year.taxBusinessCategory,
  taxableFrom: year.taxableFrom,
})

export const taxProfile = (db: DataDb, fiscalYearId: number): TaxProfile =>
  profileOf(requireFiscalYear(db, fiscalYearId))

/** その日の年度の申告のしかた。年度の無い日付（まだ始めていない年など）は、いちばん新しい年度の内容を使う。 */
export function taxProfileOn(db: DataDb, date: string | null | undefined): TaxProfile | null {
  const years = db.select().from(fiscalYears).orderBy(asc(fiscalYears.startDate)).all()
  const year =
    years.find((y) => date != null && y.startDate <= date && date <= y.endDate) ?? years.at(-1)
  return year ? profileOf(year) : null
}

/** 次の年度へ引き継ぐ内容。課税事業者になった日は、その年だけのもの。 */
export const nextYearProfile = (year: FiscalYearRow): TaxProfile => ({
  ...profileOf(year),
  taxableFrom: null,
})

/** 申告のしかたを変える（送られた項目だけ）。変えるのは選んだ年度だけで、ほかの年度には写さない。 */
export function updateTaxProfile(
  db: DataDb,
  fiscalYearId: number,
  patch: TaxProfilePatch,
): TaxProfile {
  const year = requireFiscalYear(db, fiscalYearId)
  const next: TaxProfile = { ...profileOf(year), ...patch }
  if (next.taxMethod === 'exempt') next.taxableFrom = null
  check(next, year)
  db.update(fiscalYears).set(next).where(eq(fiscalYears.id, year.id)).run()
  return next
}

function check(next: TaxProfile, { startDate, endDate }: FiscalYearRow): void {
  if (next.filingType !== 'blue' && next.filingType !== 'white')
    throw new Error('filingType は blue / white で指定してください')
  if (!['simplified', 'general', 'exempt'].includes(next.taxMethod))
    throw new Error('taxMethod は simplified / general / exempt で指定してください')
  if (next.taxBusinessCategory !== null && ![1, 2, 3, 4, 5, 6].includes(next.taxBusinessCategory))
    throw new Error('事業区分は第1種から第6種で指定してください')
  for (const flag of [next.blueDeductionETax, next.blueQualifiedBooks])
    if (typeof flag !== 'boolean')
      throw new Error('青色申告特別控除の要件は true / false で指定してください')
  const { taxableFrom } = next
  if (taxableFrom === null) return
  if (!isDate(taxableFrom)) throw new Error('課税事業者になった日は、実在する日付で入れてください')
  if (taxableFrom < startDate || taxableFrom > endDate)
    throw new Error(`課税事業者になった日は、${startDate.slice(0, 4)}年の日付で入れてください`)
  if (taxableFrom === startDate) next.taxableFrom = null // 1月1日からなら、1年を通して課税事業者
}
