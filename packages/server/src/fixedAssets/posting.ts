import { and, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm'
import {
  yen,
  type AssetPostingState,
  type AssetYearView,
  type DepreciationPostingResult,
  type OutsideChoice,
  type RecordMethod,
} from '@kanean/shared'
import type { DataDb, DataTx } from '../db/router.js'
import {
  bookedClosingEntries,
  closingEntriesState,
  debitTo,
  replaceClosingEntries,
  type ClosingEntry,
  type ClosingLine,
} from '../closing/entries.js'
import { findAccountIdByName, requireAccountIdByName, requireFiscalYear } from '../db/lookups.js'
import { depreciationEntries, journalEntries, journalLines } from '../db/data/schema.js'
import { deleteEntry } from '../journal/entries.js'
import {
  ACCUMULATED,
  assetAccounts,
  DEPRECIATION,
  OWNER_DRAW,
  recordMethodOf,
  writesOffDirectly,
} from './accounts.js'
import { matchedOutside, syncOutsideDepreciation, unmatchedOutside } from './outside.js'
import {
  assetYears,
  isGoneBy,
  keepsDepreciating,
  listAssetRows,
  minorSpecialCap,
  yearOf,
  type AssetRow,
} from './rows.js'

/**
 * 減価償却の仕訳（accounting-spec §8）。期末の日付で資産ごとに1本。
 *   借) 減価償却費 = 必要経費になる額 / 借) 事業主貸 = 家事分 / 貸) 減価償却累計額（間接法）か資産の科目 = 償却費の全額
 */

interface DepreciationPlan {
  recordMethod: RecordMethod
  /** 起こす仕訳と、その元になった償却。year が null なら累計額の振替だけ。 */
  items: { asset: AssetRow; year: AssetYearView | null; entry: ClosingEntry }[]
  skipped: AssetPostingState['skipped']
}

/** 償却の仕訳の明細。 */
export function depreciationLines(
  db: DataDb,
  year: AssetYearView,
  creditAccountId: number,
): ClosingLine[] {
  const lines: ClosingLine[] = [
    {
      side: 'debit',
      accountId: requireAccountIdByName(db, DEPRECIATION),
      amount: year.businessAmount,
    },
    {
      side: 'debit',
      accountId: requireAccountIdByName(db, OWNER_DRAW),
      amount: year.householdAmount,
    },
    { side: 'credit', accountId: creditAccountId, amount: year.depreciationAmount },
  ]
  return lines.filter((l) => l.amount > 0)
}

/** 台帳から、この年度の償却の仕訳を計算する（書き込まない）。外から入れた仕訳がある資産は、除く。 */
function planDepreciation(db: DataDb, fiscalYearId: number): DepreciationPlan {
  const { startDate } = requireFiscalYear(db, fiscalYearId)
  const target = yearOf(startDate)
  const recordMethod = recordMethodOf(db)
  const accounts = assetAccounts(db)
  const accumulatedId = recordMethod === 'indirect' ? requireAccountIdByName(db, ACCUMULATED) : null
  const accumulated =
    recordMethod === 'indirect' ? accumulatedByAsset(db, startDate) : new Map<number, number>()
  const outside = new Set(matchedOutside(db, fiscalYearId).map((m) => m.assetId))

  const items: DepreciationPlan['items'] = []
  const skipped: DepreciationPlan['skipped'] = []
  let minorSpecialTotal = 0
  for (const asset of listAssetRows(db)) {
    // 手放した資産は、その年の償却も処分の仕訳と一緒に入れてある。一括償却だけは手放したあとも続く。
    if (isGoneBy(asset, target) && !keepsDepreciating(asset)) continue
    const direct = writesOffDirectly(asset, accounts, recordMethod)
    const creditAccountId = direct ? asset.accountId : accumulatedId
    // いまは資産から直接引く物で、前の年度に累計額へ溜めた分があれば、資産の科目へ振り替える。
    const carried =
      direct && accumulatedId !== null && asset.accountId !== null
        ? (accumulated.get(asset.id) ?? 0)
        : 0
    let year = assetYears(db, asset)?.years.find((y) => y.year === target) ?? null

    if (year && asset.depreciationMethod === 'minor_special') {
      const cap = minorSpecialCap(db, target)
      if (minorSpecialTotal + asset.acquisitionCost > cap) {
        skipped.push({
          assetId: asset.id,
          name: asset.name,
          reason: `少額特例の${target}年の枠（${cap / 10_000}万円）を超えています。ほかの償却のしかたに変えてください`,
        })
        year = null
      } else minorSpecialTotal += asset.acquisitionCost
    }
    if (outside.has(asset.id)) continue
    if (year && creditAccountId === null) {
      skipped.push({ assetId: asset.id, name: asset.name, reason: '勘定科目が決まっていません' })
      year = null
    }
    const lines =
      year && creditAccountId !== null ? depreciationLines(db, year, creditAccountId) : []
    if (carried > 0 && accumulatedId !== null && asset.accountId !== null) {
      lines.push(
        { side: 'debit', accountId: accumulatedId, amount: carried },
        { side: 'credit', accountId: asset.accountId, amount: carried },
      )
    }
    if (lines.length > 0)
      items.push({
        asset,
        year,
        entry: {
          ref: String(asset.id),
          description: `${year ? '減価償却' : '減価償却累計額の振替'} ${asset.name}`,
          lines,
        },
      })
  }
  return { recordMethod, items, skipped }
}

/** 償却の仕訳で、資産ごとに減価償却累計額へ溜めてある額（before より前の年度の分）。 */
export function accumulatedByAsset(db: DataDb, before: string): Map<number, number> {
  const accumulatedId = findAccountIdByName(db, ACCUMULATED)
  if (accumulatedId === null) return new Map()
  const rows = db
    .select({
      ref: journalEntries.sourceRef,
      amount: sql<number>`sum(case when ${journalLines.side} = 'credit' then ${journalLines.amount} else -${journalLines.amount} end)`,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
    .where(
      and(
        eq(journalEntries.source, 'depreciation'),
        eq(journalLines.accountId, accumulatedId),
        lt(journalEntries.entryDate, before),
      ),
    )
    .groupBy(journalEntries.sourceRef)
    .all()
  return new Map(rows.map((r) => [Number(r.ref), r.amount]))
}

/** 償却の仕訳が、いまの台帳どおりに入っているか。額は必要経費になる分。締めた年度は入っている仕訳が正。 */
export function depreciationState(db: DataDb, fiscalYearId: number): AssetPostingState {
  const booked = bookedClosingEntries(db, fiscalYearId, 'depreciation')
  const amountOf = debitTo(requireAccountIdByName(db, DEPRECIATION))
  const linked = matchedOutside(db, fiscalYearId)
  const matched = {
    count: linked.length,
    amount: yen(linked.reduce((sum, m) => sum + m.amount, 0)),
  }
  if (requireFiscalYear(db, fiscalYearId).status === 'closed')
    return {
      ...closingEntriesState(booked, booked, amountOf),
      skipped: [],
      outside: { matched, others: [] },
    }
  const { items, skipped } = planDepreciation(db, fiscalYearId)
  return {
    ...closingEntriesState(
      items.map((i) => i.entry),
      booked,
      amountOf,
    ),
    skipped,
    outside: { matched, others: unmatchedOutside(db, fiscalYearId) },
  }
}

/**
 * この年度の償却の仕訳を入れる（入っていれば入れ替える）。
 * 台帳に結び付かない償却の仕訳がほかにあれば、二重になるかもしれないので、どうするか（outside）を決めてもらう。
 */
export function postDepreciation(
  db: DataDb,
  fiscalYearId: number,
  outside?: OutsideChoice,
): DepreciationPostingResult {
  syncOutsideDepreciation(db)
  const others = unmatchedOutside(db, fiscalYearId)
  if (
    others.length > 0 &&
    outside === undefined &&
    planDepreciation(db, fiscalYearId).items.length > 0
  ) {
    throw new Error(
      `減価償却費の仕訳が、ほかに${others.length}件入っています。二重にならないように、固定資産の画面でどちらを使うか選んでください`,
    )
  }
  if (outside === 'replace' && others.some((e) => !e.only))
    throw new Error(
      '償却のほかの科目も入っている仕訳があるので、入れ替えられません。仕訳帳で、その仕訳から減価償却の行を消してください',
    )
  const fiscalYear = requireFiscalYear(db, fiscalYearId)
  return db.transaction((tx) => {
    if (outside === 'replace')
      for (const e of others) deleteEntry(db, e.id, '固定資産台帳の償却の仕訳に入れ替えたため')
    const { recordMethod, items, skipped } = planDepreciation(db, fiscalYearId)
    clearDepreciationEntries(tx, fiscalYearId)
    const ids = replaceClosingEntries(
      tx,
      fiscalYear,
      'depreciation',
      items.map((i) => i.entry),
    )
    for (const [i, { asset, year }] of items.entries())
      if (year) recordYear(tx, { assetId: asset.id, fiscalYearId, journalEntryId: ids[i] }, year)
    const years = items.flatMap((i) => i.year ?? [])
    return {
      recordMethod,
      posted: years.length,
      skipped,
      totalDepreciation: yen(years.reduce((s, y) => s + y.depreciationAmount, 0)),
      totalBusinessAmount: yen(years.reduce((s, y) => s + y.businessAmount, 0)),
    }
  })
}

/** 台帳から入れた償却の仕訳を取り消す。手放した資産の、手放した日の仕訳は残す。 */
export function cancelDepreciation(db: DataDb, fiscalYearId: number): void {
  db.transaction((tx) => {
    clearDepreciationEntries(tx, fiscalYearId)
    replaceClosingEntries(tx, requireFiscalYear(db, fiscalYearId), 'depreciation', [])
  })
}

/** 帳簿に入れた償却を、年度の記録として残す。 */
export function recordYear(
  tx: DataTx,
  {
    assetId,
    fiscalYearId,
    journalEntryId,
  }: { assetId: number; fiscalYearId: number; journalEntryId: number },
  year: AssetYearView,
): void {
  tx.insert(depreciationEntries)
    .values({
      fixedAssetId: assetId,
      fiscalYearId,
      openingBookValue: year.openingBookValue,
      depreciationAmount: year.depreciationAmount,
      businessAmount: year.businessAmount,
      closingBookValue: year.closingBookValue,
      businessUseRatio: year.businessUseRatio,
      journalEntryId,
    })
    .run()
}

/**
 * 台帳から入れた、当年度の償却の記録を消す。除却・売却と一緒に入れた償却と、外から入れた仕訳に結び付けた償却は残す。
 * 仕訳を手で消したあとに残る行（journalEntryId=null）も、二重計上にならないよう消す。
 */
function clearDepreciationEntries(tx: DataTx, fiscalYearId: number): void {
  const own = tx
    .select({ id: journalEntries.id })
    .from(journalEntries)
    .where(
      and(eq(journalEntries.fiscalYearId, fiscalYearId), eq(journalEntries.source, 'depreciation')),
    )
  tx.delete(depreciationEntries)
    .where(
      and(
        eq(depreciationEntries.fiscalYearId, fiscalYearId),
        or(
          isNull(depreciationEntries.journalEntryId),
          inArray(depreciationEntries.journalEntryId, own),
        ),
      ),
    )
    .run()
}
