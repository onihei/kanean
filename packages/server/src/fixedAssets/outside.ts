import { and, asc, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm'
import { yen, type OutsideDepreciation } from '@kanean/shared'
import { GENERATED_SOURCES } from '../closing/entries.js'
import {
  depreciationEntries,
  fiscalYears,
  journalEntries,
  journalLines,
  openingBalances,
} from '../db/data/schema.js'
import { findAccountIdByName, openFiscalYears } from '../db/lookups.js'
import type { DataDb } from '../db/router.js'
import { setRecordMethod } from '../masters/businessSettings.js'
import { ACCUMULATED, assetAccounts, DEPRECIATION, OWNER_DRAW, recordMethodOf } from './accounts.js'
import { assetYears, isGoneBy, keepsDepreciating, listAssetRows, yearOf } from './rows.js'

/**
 * 台帳から作ったのではない、減価償却の仕訳（前の会計ソフトから移したもの・手で入れたもの）。
 *
 * 台帳の計算と同じ額なら、それを台帳の償却とみなす（depreciation_entries に、その仕訳を結び付ける）。
 * 台帳からも入れると、同じ償却が二重に経費になるため。結び付けは帳簿と台帳から決まるので、参照のたびに合わせ直す。
 */

interface OutsideEntry extends OutsideDepreciation {
  /** 減った額の全部（資産の科目か減価償却累計額の貸方）。 */
  total: number
  /** 直接引いている資産の科目。 */
  credited: number[]
}

/** この年度の、台帳から作ったのではない減価償却の仕訳。 */
export function outsideDepreciation(db: DataDb, fiscalYearId: number): OutsideEntry[] {
  const expenseId = findAccountIdByName(db, DEPRECIATION)
  if (expenseId === null) return []
  const ids = db
    .selectDistinct({ id: journalEntries.id })
    .from(journalEntries)
    .innerJoin(journalLines, eq(journalLines.entryId, journalEntries.id))
    .where(
      and(
        eq(journalEntries.fiscalYearId, fiscalYearId),
        eq(journalEntries.status, 'confirmed'),
        eq(journalLines.accountId, expenseId),
        notInArray(journalEntries.source, [...GENERATED_SOURCES]),
      ),
    )
    .all()
    .map((r) => r.id)
  if (ids.length === 0) return []

  const accumulatedId = findAccountIdByName(db, ACCUMULATED)
  const drawId = findAccountIdByName(db, OWNER_DRAW)
  const assets = assetAccounts(db)
  const entries = new Map<number, OutsideEntry>()
  for (const l of db
    .select({
      id: journalEntries.id,
      date: journalEntries.entryDate,
      description: journalEntries.description,
      side: journalLines.side,
      accountId: journalLines.accountId,
      amount: journalLines.amount,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
    .where(inArray(journalEntries.id, ids))
    .orderBy(asc(journalEntries.entryDate), asc(journalEntries.id), asc(journalLines.lineNo))
    .all()) {
    const entry = entries.get(l.id) ?? {
      id: l.id,
      date: l.date,
      description: l.description,
      amount: yen(0),
      only: true,
      total: 0,
      credited: [],
    }
    const debit = l.side === 'debit' ? l.amount : -l.amount
    if (l.accountId === expenseId) entry.amount = yen(entry.amount + debit)
    else if (l.accountId === accumulatedId || assets.has(l.accountId)) {
      entry.total -= debit
      if (l.accountId !== accumulatedId) entry.credited.push(l.accountId)
    } else if (l.accountId !== drawId) entry.only = false
    entries.set(l.id, entry)
  }
  return [...entries.values()]
}

/**
 * 移した仕訳が、減った額を資産の科目から直接引いていれば、この帳簿の償却も直接法にする（変えたら true）。
 * 減価償却累計額を使っている帳簿では変えない。形のない資産はどちらの方法でも直接引くので、手がかりにしない。
 */
export function adoptDirectMethod(db: DataDb): boolean {
  if (recordMethodOf(db) === 'direct') return false
  const accumulatedId = findAccountIdByName(db, ACCUMULATED)
  if (accumulatedId !== null) {
    const used = (table: typeof journalLines | typeof openingBalances) =>
      db
        .select({ id: table.id })
        .from(table)
        .where(eq(table.accountId, accumulatedId))
        .limit(1)
        .get() !== undefined
    if (used(journalLines) || used(openingBalances)) return false
  }
  const assets = assetAccounts(db)
  const tangible = (id: number) => ['equipment', 'building'].includes(assets.get(id)!.kind)
  const direct = db
    .select({ id: fiscalYears.id })
    .from(fiscalYears)
    .all()
    .some((y) => outsideDepreciation(db, y.id).some((e) => e.credited.some(tangible)))
  if (direct) setRecordMethod(db, 'direct')
  return direct
}

const sum = <T>(rows: readonly T[], of: (row: T) => number): number =>
  rows.reduce((total, row) => total + of(row), 0)

interface Planned {
  assetId: number
  accountId: number | null
  /** 必要経費になる額と、減った額の全部。 */
  expense: number
  total: number
}

export interface OutsideMatch {
  assetId: number
  entryId: number
  expense: number
  total: number
}

/**
 * 台帳の償却と、外から入れた仕訳を組にする。端数処理はソフトによって違うので、1件につき1円までの差は同じとみなす。
 * 1件ずつ組にできなければ、合計どうしで比べる（1本の仕訳にまとめたり、家事分を別の仕訳で引いたりするソフトがある）。
 */
export function matchOutside(
  planned: readonly Planned[],
  entries: readonly OutsideEntry[],
): OutsideMatch[] {
  const left = [...entries]
  const matches: OutsideMatch[] = []
  const rest: Planned[] = []
  const near = (a: number, b: number, slack: number): boolean => Math.abs(a - b) <= slack
  for (const p of planned) {
    const fits = (slack: number) => (e: OutsideEntry) =>
      e.amount > 0 && near(e.amount, p.expense, slack) && near(e.total, p.total, slack)
    const own = (e: OutsideEntry) => p.accountId !== null && e.credited.includes(p.accountId)
    const at = [
      (e: OutsideEntry) => fits(0)(e) && own(e),
      fits(0),
      (e: OutsideEntry) => fits(1)(e) && own(e),
      fits(1),
    ]
      .map((test) => left.findIndex(test))
      .find((i) => i >= 0)
    if (at === undefined) {
      rest.push(p)
      continue
    }
    const [entry] = left.splice(at, 1)
    matches.push({
      assetId: p.assetId,
      entryId: entry.id,
      expense: entry.amount,
      total: entry.total,
    })
  }

  const expense = sum(left, (e) => e.amount)
  if (
    rest.length === 0 ||
    left.length === 0 ||
    expense <= 0 ||
    !near(
      expense,
      sum(rest, (p) => p.expense),
      rest.length,
    )
  )
    return matches
  const total = sum(left, (e) => e.total)
  // 合計の端数の差は、いちばん額の大きい資産に寄せる。
  const largest = rest.reduce((a, b) => (b.total > a.total ? b : a))
  const spare = {
    expense: expense - sum(rest, (p) => p.expense),
    total: near(
      total,
      sum(rest, (p) => p.total),
      rest.length,
    )
      ? total - sum(rest, (p) => p.total)
      : 0,
  }
  for (const p of rest) {
    const entry =
      left.find((e) => p.accountId !== null && e.credited.includes(p.accountId)) ?? left[0]
    const extra = p === largest ? spare : { expense: 0, total: 0 }
    matches.push({
      assetId: p.assetId,
      entryId: entry.id,
      expense: p.expense + extra.expense,
      total: p.total + extra.total,
    })
  }
  return matches
}

/** 前回合わせてから書き込みが無ければ計算を省くための、帳簿ごとの記録（SQLite の total_changes）。 */
const syncedAt = new WeakMap<object, number>()

/** 開いている年度の、外から入れた償却の仕訳を、台帳に結び付ける。内容が同じなら書き込まない。 */
export function syncOutsideDepreciation(db: DataDb): void {
  const changes = (): number => db.$client.prepare('SELECT total_changes()').pluck().get() as number
  if (syncedAt.get(db.$client) === changes()) return
  for (const year of openFiscalYears(db)) syncYear(db, year.id, yearOf(year.startDate))
  syncedAt.set(db.$client, changes())
}

function syncYear(db: DataDb, fiscalYearId: number, year: number): void {
  // 結び付けていた仕訳が消えたら、その償却の記録も要らない。
  db.delete(depreciationEntries)
    .where(
      and(
        eq(depreciationEntries.fiscalYearId, fiscalYearId),
        isNull(depreciationEntries.journalEntryId),
      ),
    )
    .run()
  const rows = db
    .select({
      id: depreciationEntries.id,
      assetId: depreciationEntries.fixedAssetId,
      entryId: depreciationEntries.journalEntryId,
      total: depreciationEntries.depreciationAmount,
      expense: depreciationEntries.businessAmount,
      opening: depreciationEntries.openingBookValue,
      outside: sql<number>`${journalEntries.source} not in ${[...GENERATED_SOURCES]}`,
    })
    .from(depreciationEntries)
    .innerJoin(journalEntries, eq(depreciationEntries.journalEntryId, journalEntries.id))
    .where(eq(depreciationEntries.fiscalYearId, fiscalYearId))
    .all()
  const linked = rows.filter((r) => r.outside)
  const entries = outsideDepreciation(db, fiscalYearId)
  if (entries.length === 0 && linked.length === 0) return

  // 台帳からもう入れてある資産は、外の仕訳とは結び付けない（二重になっていることを知らせる）。
  const booked = new Set(rows.filter((r) => !r.outside).map((r) => r.assetId))
  const plans = new Map(
    listAssetRows(db)
      .filter(
        (asset) => !booked.has(asset.id) && (!isGoneBy(asset, year) || keepsDepreciating(asset)),
      )
      .flatMap((asset) => {
        const plan = assetYears(db, asset, { planned: year })?.years.find((y) => y.year === year)
        return plan ? [[asset.id, { asset, plan }] as const] : []
      }),
  )
  const matches = matchOutside(
    [...plans.values()]
      .filter(({ plan }) => plan.businessAmount > 0)
      .map(({ asset, plan }) => ({
        assetId: asset.id,
        accountId: asset.accountId,
        expense: plan.businessAmount,
        total: plan.depreciationAmount,
      })),
    entries,
  )
  const opening = (m: OutsideMatch) => plans.get(m.assetId)!.plan.openingBookValue
  const keyOf = (
    r: { assetId: number; entryId: number | null; expense: number; total: number },
    at: number,
  ): string => [r.assetId, r.entryId, r.expense, r.total, at].join('/')
  const wanted = new Set(matches.map((m) => keyOf(m, opening(m))))
  if (linked.length === matches.length && linked.every((r) => wanted.has(keyOf(r, r.opening))))
    return

  db.transaction((tx) => {
    if (linked.length > 0)
      tx.delete(depreciationEntries)
        .where(
          inArray(
            depreciationEntries.id,
            linked.map((r) => r.id),
          ),
        )
        .run()
    for (const m of matches) {
      const { plan } = plans.get(m.assetId)!
      tx.insert(depreciationEntries)
        .values({
          fixedAssetId: m.assetId,
          fiscalYearId,
          openingBookValue: plan.openingBookValue,
          depreciationAmount: m.total,
          businessAmount: m.expense,
          closingBookValue: plan.openingBookValue - m.total,
          businessUseRatio: plan.businessUseRatio,
          journalEntryId: m.entryId,
        })
        .run()
    }
  })
}

/** 台帳に結び付いていない、外から入れた償却の仕訳。合計どうしで結び付けたときは、残りの仕訳も台帳の償却に数えてある。 */
export function unmatchedOutside(db: DataDb, fiscalYearId: number): OutsideDepreciation[] {
  const entries = outsideDepreciation(db, fiscalYearId)
  const matched = matchedOutside(db, fiscalYearId)
  if (sum(entries, (e) => e.amount) === sum(matched, (m) => m.amount)) return []
  const linked = new Set(matched.map((m) => m.entryId))
  return entries
    .filter((e) => !linked.has(e.id))
    .map(({ id, date, description, amount, only }) => ({ id, date, description, amount, only }))
}

/** 台帳に結び付いている、外から入れた償却。 */
export function matchedOutside(
  db: DataDb,
  fiscalYearId: number,
): { assetId: number; entryId: number; amount: number }[] {
  return db
    .select({
      assetId: depreciationEntries.fixedAssetId,
      entryId: journalEntries.id,
      amount: depreciationEntries.businessAmount,
    })
    .from(depreciationEntries)
    .innerJoin(journalEntries, eq(depreciationEntries.journalEntryId, journalEntries.id))
    .where(
      and(
        eq(depreciationEntries.fiscalYearId, fiscalYearId),
        notInArray(journalEntries.source, [...GENERATED_SOURCES]),
      ),
    )
    .all()
}
