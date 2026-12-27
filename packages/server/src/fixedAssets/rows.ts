import { and, eq, lt } from 'drizzle-orm'
import { isDate, yen, type AssetYearView, type Yen } from '@kanean/shared'
import {
  assetSchedule,
  depreciationMonthsInYear,
  minorAssetAnnualCap,
  monthsInBusiness,
  openingBookValueOf,
  type AssetTerms,
  type AssetYear,
} from '@kanean/core'
import { GENERATED_SOURCES } from '../closing/entries.js'
import type { DataDb } from '../db/router.js'
import { depreciationEntries, fiscalYears, fixedAssets, journalEntries } from '../db/data/schema.js'
import { NotFoundError } from '../http/errors.js'
import { getBusinessSettings } from '../masters/businessSettings.js'
import { assetAccounts } from './accounts.js'

/** 台帳の行から、年ごとの償却を組み立てる。 */

export type AssetRow = typeof fixedAssets.$inferSelect

export const yearOf = (iso: string): number => Number(iso.slice(0, 4))

export function requireDate(value: string | null | undefined, label: string): string {
  if (!value) throw new Error(`${label}を入れてください`)
  if (!isDate(value)) throw new Error(`${label} ${value} は存在しない日付です`)
  return value
}

/** 管理番号順。番号の無い資産は、そのあとに登録順。一覧も決算書の並びもこれ。 */
export const byManagementNo = (
  a: Pick<AssetRow, 'id' | 'managementNo'>,
  b: Pick<AssetRow, 'id' | 'managementNo'>,
): number =>
  Number(a.managementNo === null) - Number(b.managementNo === null) ||
  (a.managementNo ?? '').localeCompare(b.managementNo ?? '', 'ja', { numeric: true }) ||
  a.id - b.id

export const listAssetRows = (db: DataDb): AssetRow[] =>
  db.select().from(fixedAssets).all().sort(byManagementNo)

export function requireAssetRow(db: DataDb, id: number): AssetRow {
  const row = db.select().from(fixedAssets).where(eq(fixedAssets.id, id)).all()[0]
  if (!row) throw new NotFoundError(`固定資産 ${id} が見つかりません`)
  return row
}

export type TermColumns = Pick<
  AssetRow,
  | 'accountId'
  | 'acquisitionCost'
  | 'acquiredDate'
  | 'businessStartDate'
  | 'depreciationMethod'
  | 'usefulLife'
  | 'depreciationRate'
  | 'businessUseRatio'
  | 'openingYear'
  | 'openingBookValue'
  | 'chosenAmounts'
  | 'retiredDate'
>

export const serviceStartOf = (
  asset: Pick<AssetRow, 'acquiredDate' | 'businessStartDate'>,
): string | null => asset.businessStartDate ?? asset.acquiredDate

/** 償却の計算の条件。使い始めた日が分からなければ計算できない。 */
export function termsOf(asset: TermColumns): AssetTerms | null {
  const serviceStart = serviceStartOf(asset)
  if (!serviceStart) return null
  return {
    method: asset.depreciationMethod,
    acquisitionCost: yen(asset.acquisitionCost),
    serviceStart,
    usefulLife: asset.usefulLife,
    rate: asset.depreciationRate,
    businessUseRatio: asset.businessUseRatio,
    opening:
      asset.openingYear == null || asset.openingBookValue == null
        ? null
        : { year: asset.openingYear, bookValue: yen(asset.openingBookValue) },
    disposedDate: asset.retiredDate,
    chosen: asset.chosenAmounts,
  }
}

export interface AssetYears {
  years: AssetYearView[]
  /** 締めた年度で償却してある。 */
  closed: boolean
}

/**
 * 年ごとの償却。締めた年度は申告した額、台帳の外から入れた仕訳（outside.ts）はその仕訳の額をそのまま使い、
 * 続きの年はその残高から計算する。計算できない資産は null。
 * planned の年は、外から入れた仕訳があっても、台帳の条件から計算する。
 */
export function assetYears(
  db: DataDb,
  asset: TermColumns & { id?: number },
  { planned }: { planned?: number } = {},
): AssetYears | null {
  const booked = asset.id == null ? [] : bookedYears(db, asset.id, asset)
  const facts = booked.filter((b) => b.closed || (b.outside && b.view.year !== planned))
  const closed = booked.some((b) => b.closed)
  const conditions = termsOf(asset)
  const intangible =
    asset.accountId !== null && assetAccounts(db).get(asset.accountId)?.kind === 'intangible'
  const terms = conditions && { ...conditions, intangible, lumpSumBefore: lumpSumBefore(db, asset) }
  if (!terms || !assetSchedule(terms))
    return facts.length > 0 ? { years: facts.map((f) => f.view), closed } : null

  const view = (y: AssetYear): AssetYearView => ({
    ...y,
    businessUseRatio: asset.businessUseRatio,
    booked: booked.some((b) => b.view.year === y.year && b.view.booked),
  })
  const years: AssetYearView[] = []
  let { opening } = terms
  for (const { view: fact } of facts) {
    years.push(
      ...(assetSchedule({ ...terms, opening }) ?? [])
        .filter((y) => y.year < fact.year && y.year > (years.at(-1)?.year ?? 0))
        .map(view),
      fact,
    )
    opening = { year: fact.year + 1, bookValue: fact.closingBookValue }
  }
  years.push(...(assetSchedule({ ...terms, opening }) ?? []).map(view))
  return { years, closed }
}

/** 一括償却は、同じ年に使い始めた物をまとめて3で割る。この物より先に登録した分の取得価額。 */
function lumpSumBefore(db: DataDb, asset: TermColumns & { id?: number }): Yen {
  const start = serviceStartOf(asset)
  if (asset.depreciationMethod !== 'lump_sum' || !start) return yen(0)
  const earlier = db
    .select()
    .from(fixedAssets)
    .where(
      and(
        eq(fixedAssets.depreciationMethod, 'lump_sum'),
        asset.id == null ? undefined : lt(fixedAssets.id, asset.id),
      ),
    )
    .all()
    .filter((a) => serviceStartOf(a)?.slice(0, 4) === start.slice(0, 4))
  return yen(earlier.reduce((sum, a) => sum + a.acquisitionCost, 0))
}

const GENERATED: readonly string[] = GENERATED_SOURCES

/** 帳簿に入れてある償却。outside は、台帳から作ったのではない仕訳のもの。 */
function bookedYears(
  db: DataDb,
  assetId: number,
  asset: TermColumns,
): { closed: boolean; outside: boolean; view: AssetYearView }[] {
  return db
    .select({ entry: depreciationEntries, year: fiscalYears, source: journalEntries.source })
    .from(depreciationEntries)
    .innerJoin(fiscalYears, eq(depreciationEntries.fiscalYearId, fiscalYears.id))
    .leftJoin(journalEntries, eq(depreciationEntries.journalEntryId, journalEntries.id))
    .where(and(eq(depreciationEntries.fixedAssetId, assetId)))
    .all()
    .map(({ entry, year: fy, source }) => {
      const year = yearOf(fy.startDate)
      return {
        closed: fy.status === 'closed',
        outside: source !== null && !GENERATED.includes(source),
        view: {
          year,
          months: depreciationMonthsInYear(
            serviceStartOf(asset),
            asset.depreciationMethod === 'lump_sum' ? null : asset.retiredDate,
            year,
          ),
          openingBookValue: yen(entry.openingBookValue),
          depreciationAmount: yen(entry.depreciationAmount),
          businessAmount: yen(entry.businessAmount),
          householdAmount: yen(entry.depreciationAmount - entry.businessAmount),
          closingBookValue: yen(entry.closingBookValue),
          businessUseRatio: entry.businessUseRatio,
          booked: entry.journalEntryId !== null,
        },
      }
    })
    .sort((a, b) => a.view.year - b.view.year)
}

/** 選んだ年のはじめの未償却残高。 */
export function openingOf(
  asset: TermColumns,
  years: readonly AssetYearView[],
  year: number,
): number {
  const terms = termsOf(asset)
  return terms ? openingBookValueOf(terms, years, year) : asset.acquisitionCost
}

/** 手放したときの帳簿価額。 */
export function bookValueAtDisposal(asset: AssetRow, years: readonly AssetYearView[]): number {
  const year = yearOf(asset.retiredDate ?? '')
  return years.find((y) => y.year === year)?.closingBookValue ?? openingOf(asset, years, year)
}

/** 家で使っていた物は、使い始めた年の未償却残高から計算を始めている。 */
export function isPrivateUse(asset: AssetRow): boolean {
  const start = serviceStartOf(asset)
  return start !== null && asset.openingYear === yearOf(start)
}

/** 少額特例の、その年の枠。開業した年は、開業した月から12月までの月割りになる。 */
export const minorSpecialCap = (db: DataDb, year: number): Yen =>
  minorAssetAnnualCap(monthsInBusiness(getBusinessSettings(db).openedOn, year))

/** その年の終わりまでに手放している。 */
export const isGoneBy = (asset: Pick<AssetRow, 'retiredDate'>, year: number): boolean =>
  asset.retiredDate !== null && yearOf(asset.retiredDate) <= year

/** 手放しても償却だけが続く資産。 */
export const keepsDepreciating = (asset: Pick<AssetRow, 'depreciationMethod'>): boolean =>
  asset.depreciationMethod === 'lump_sum'
