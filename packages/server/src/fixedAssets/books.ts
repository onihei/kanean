import { and, asc, eq, gte, inArray, like, notInArray, or } from 'drizzle-orm'
import {
  yen,
  type AssetAccountCheck,
  type AssetCandidate,
  type AssetRegister,
  type OpeningShift,
} from '@kanean/shared'
import { ASSET_THRESHOLD, PREPAID_THRESHOLD } from '@kanean/core'
import type { DataDb } from '../db/router.js'
import { GENERATED_SOURCES } from '../closing/entries.js'
import { isFirstOpenYear } from '../closing/openingBalances.js'
import { requireAccountIdByName, requireFiscalYear } from '../db/lookups.js'
import {
  accounts,
  fiscalYears,
  journalEntries,
  journalLines,
  openingBalances,
} from '../db/data/schema.js'
import { accountAggregates } from '../reports/base.js'
import { ACCUMULATED, assetAccounts, recordMethodOf, writesOffDirectly } from './accounts.js'
import { grossOf } from './disposal.js'
import { accumulatedByAsset, depreciationState } from './posting.js'
import { listFixedAssets, minorSpecialOf } from './register.js'
import {
  assetYears,
  isGoneBy,
  isPrivateUse,
  keepsDepreciating,
  listAssetRows,
  openingOf,
  serviceStartOf,
  yearOf,
  type AssetRow,
} from './rows.js'

/** 固定資産台帳と帳簿の突き合わせ。台帳に無い購入と、残高の食い違いを見つける。 */

export function assetRegister(db: DataDb, fiscalYearId: number): AssetRegister {
  const year = yearOf(requireFiscalYear(db, fiscalYearId).startDate)
  const checks = assetAccountChecks(db, fiscalYearId)
  return {
    year,
    assets: listFixedAssets(db, year),
    posting: depreciationState(db, fiscalYearId),
    minorSpecial: minorSpecialOf(db, year),
    checks,
    openingShifts: isFirstOpenYear(db, fiscalYearId) ? openingShifts(checks) : [],
    candidates: purchaseCandidates(db, fiscalYearId),
  }
}

/** 資産の科目と減価償却累計額について、帳簿の残高と、台帳から計算した残高。どちらも0の科目は出さない。 */
export function assetAccountChecks(db: DataDb, fiscalYearId: number): AssetAccountCheck[] {
  const year = yearOf(requireFiscalYear(db, fiscalYearId).startDate)
  const accumulatedId = requireAccountIdByName(db, ACCUMULATED)
  const start = registerBalances(db, year, 'start')
  const end = registerBalances(db, year, 'end')
  const books = new Map(accountAggregates(db, fiscalYearId).map((b) => [b.accountId, b.balance]))
  const opening = new Map<number, number>()
  for (const o of db
    .select()
    .from(openingBalances)
    .where(eq(openingBalances.fiscalYearId, fiscalYearId))
    .all()) {
    opening.set(
      o.accountId,
      (opening.get(o.accountId) ?? 0) +
        ((o.side === 'debit') === (o.accountId !== accumulatedId) ? o.amount : -o.amount),
    )
  }
  const check = (
    accountId: number,
    accountName: string,
    at: { end: number; start: number; bookValue: number; slack: number; startSlack: number },
  ): AssetAccountCheck => ({
    accountId,
    accountName,
    books: yen(books.get(accountId) ?? 0),
    register: yen(at.end),
    slack: at.slack,
    opening: {
      books: yen(opening.get(accountId) ?? 0),
      register: yen(at.start),
      bookValue: yen(at.bookValue),
      slack: at.startSlack,
    },
  })
  const accumulated = (
    register: Map<number, RegisterBalance>,
    of: (r: RegisterBalance) => number,
  ) => [...register.values()].reduce((sum, r) => sum + of(r), 0)
  return [
    ...[...assetAccounts(db).values()].map(({ id, name }) => {
      const [from, to] = [start.get(id) ?? NOTHING, end.get(id) ?? NOTHING]
      return check(id, name, {
        end: to.amount,
        start: from.amount,
        bookValue: from.amount - from.accumulated,
        slack: to.slack,
        startSlack: from.slack + from.accumulatedSlack,
      })
    }),
    check(accumulatedId, ACCUMULATED, {
      end: accumulated(end, (r) => r.accumulated),
      start: accumulated(start, (r) => r.accumulated),
      bookValue: 0,
      slack: accumulated(end, (r) => r.accumulatedSlack),
      startSlack: accumulated(start, (r) => r.accumulatedSlack),
    }),
  ].filter((c) => c.books !== 0 || c.register !== 0)
}

/**
 * 台帳から計算した、資産の科目の残高と、その科目の分の減価償却累計額。
 * slack は、それぞれに起こりうる端数の差。この帳簿で償却していない年は、前の会計ソフトや手計算と端数処理が違うことがある。
 */
interface RegisterBalance {
  amount: number
  accumulated: number
  slack: number
  accumulatedSlack: number
}

const NOTHING: RegisterBalance = { amount: 0, accumulated: 0, slack: 0, accumulatedSlack: 0 }

/** 年のはじめ（start）か終わり（end）の、台帳から計算した残高。 */
function registerBalances(
  db: DataDb,
  year: number,
  at: 'start' | 'end',
): Map<number, RegisterBalance> {
  const last = at === 'start' ? year - 1 : year
  const recordMethod = recordMethodOf(db)
  const assets = assetAccounts(db)
  const posted =
    recordMethod === 'indirect'
      ? accumulatedByAsset(db, `${last + 1}-01-01`)
      : new Map<number, number>()

  const register = new Map<number, RegisterBalance>()
  for (const asset of listAssetRows(db)) {
    // 家で使っていた物は、事業に使い始めた年から帳簿に載る。
    const enteredOn = isPrivateUse(asset)
      ? serviceStartOf(asset)
      : (asset.acquiredDate ?? serviceStartOf(asset))
    if (asset.accountId === null || yearOf(enteredOn ?? '0000') > last) continue
    if (isGoneBy(asset, last) && !keepsDepreciating(asset)) continue
    const years = assetYears(db, asset)?.years ?? []
    const current = years.find((y) => y.year === year)
    // 今年の償却は、仕訳を入れるまで帳簿に出てこない。
    const bookValue =
      openingOf(asset, years, year) -
      (at === 'end' && current?.booked ? current.depreciationAmount : 0)
    const direct = writesOffDirectly(asset, assets, recordMethod)
    const accumulated = direct ? (posted.get(asset.id) ?? 0) : grossOf(asset) - bookValue
    const slack = years.filter((y) => y.year <= last && !y.booked).length
    const sum = register.get(asset.accountId) ?? NOTHING
    register.set(asset.accountId, {
      amount: sum.amount + bookValue + accumulated,
      accumulated: sum.accumulated + accumulated,
      slack: sum.slack + (direct ? slack : 0),
      accumulatedSlack: sum.accumulatedSlack + (direct ? 0 : slack),
    })
  }
  return register
}

const near = (a: number, b: number, slack: number): boolean => Math.abs(a - b) <= slack

/**
 * 開始残高に台帳の資産が足りないとき、台帳に合わせるために動かす額。
 * 科目ごとに、何も入れていないか、帳簿価額か取得価額を入れてあるときだけ。ほかの額なら、台帳と開始残高のどちらが違うのか決められない。
 * 端数だけ違う帳簿価額は、入れてある額（前の年の決算書の額）を残す。
 */
function openingShifts(checks: readonly AssetAccountCheck[]): OpeningShift[] {
  const accumulated = checks.find((c) => c.accountName === ACCUMULATED)
  const shifts: OpeningShift[] = []
  /** 累計額に入っているはずの額と、これから足す額。 */
  let entered = 0
  let missing = 0
  for (const { accountId, accountName, opening: o } of checks) {
    if (accountName === ACCUMULATED) continue
    const part = o.register - o.bookValue
    if (o.books === o.register) entered += part
    else if (o.books === 0) {
      shifts.push({ accountId, subAccountId: null, delta: o.register })
      missing += part
    } else if (near(o.books, o.bookValue, o.slack)) {
      if (part === 0) continue // 直接引いている資産は、帳簿価額がそのまま科目の残高になる。
      shifts.push({ accountId, subAccountId: null, delta: o.register - o.books })
      missing += o.register - o.books
    } else return []
  }
  const books = accumulated?.opening.books ?? 0
  if (books !== 0 && !near(books, entered, accumulated!.opening.slack)) return []
  const delta = missing + (books === 0 ? entered : 0)
  if (delta !== 0)
    shifts.push({ accountId: accumulated!.accountId, subAccountId: null, delta: -delta })
  return shifts
}

/** 10万円以上なら固定資産かもしれない、経費の科目。 */
const EXPENSES = ['消耗品費', '雑費']
/** 家賃と一緒に払うが、20万円以上なら何年かに分けて経費にするもの。 */
const KEY_MONEY = ['礼金', '権利金', '更新料']

/** 台帳に無い購入。固定資産の科目に入れたものと、経費に入れた大きな額のもの。締めた年度は、もう直せないので出さない。 */
export function purchaseCandidates(db: DataDb, fiscalYearId: number): AssetCandidate[] {
  const { startDate, notAssets, status } = requireFiscalYear(db, fiscalYearId)
  if (status === 'closed') return []
  const year = yearOf(startDate)
  const depreciable = [...assetAccounts(db).keys()]
  const lines = db
    .select({
      entryId: journalEntries.id,
      lineNo: journalLines.lineNo,
      date: journalEntries.entryDate,
      description: journalEntries.description,
      accountId: accounts.id,
      accountName: accounts.name,
      amount: journalLines.amount,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
    .innerJoin(accounts, eq(journalLines.accountId, accounts.id))
    .where(
      and(
        eq(journalEntries.fiscalYearId, fiscalYearId),
        eq(journalEntries.status, 'confirmed'),
        eq(journalLines.side, 'debit'),
        notInArray(journalEntries.source, [...GENERATED_SOURCES]),
        notAssets.length > 0 ? notInArray(journalEntries.id, notAssets) : undefined,
        or(
          inArray(accounts.id, depreciable),
          and(inArray(accounts.name, EXPENSES), gte(journalLines.amount, ASSET_THRESHOLD)),
          and(
            eq(accounts.name, '地代家賃'),
            gte(journalLines.amount, PREPAID_THRESHOLD),
            or(...KEY_MONEY.map((word) => like(journalEntries.description, `%${word}%`))),
          ),
        ),
      ),
    )
    .orderBy(asc(journalEntries.entryDate), asc(journalEntries.id), asc(journalLines.lineNo))
    .all()

  const linked = new Map<number, number>()
  const loose: AssetRow[] = []
  for (const asset of listAssetRows(db)) {
    if (asset.purchaseEntryId !== null)
      linked.set(asset.purchaseEntryId, (linked.get(asset.purchaseEntryId) ?? 0) + grossOf(asset))
    else if (yearOf(asset.acquiredDate ?? '0000') === year) loose.push(asset)
  }
  const takeLoose = (match: (asset: AssetRow) => boolean) => {
    const at = loose.findIndex(match)
    return at < 0 ? null : loose.splice(at, 1)[0]
  }

  const candidates: AssetCandidate[] = []
  for (const line of lines) {
    if (!depreciable.includes(line.accountId)) {
      if (!linked.has(line.entryId))
        candidates.push({ ...line, amount: yen(line.amount), kind: 'expense', registered: null })
      continue
    }
    // 1件の仕訳でいくつかの資産を買っていることがあるので、台帳に入れた残りを見る。
    const used = Math.min(linked.get(line.entryId) ?? 0, line.amount)
    if (used > 0) linked.set(line.entryId, (linked.get(line.entryId) ?? 0) - used)
    const rest = line.amount - used
    if (
      rest <= 0 ||
      takeLoose(
        (a) =>
          (a.accountId === null || a.accountId === line.accountId) && a.acquisitionCost === rest,
      )
    )
      continue
    candidates.push({ ...line, amount: yen(rest), kind: 'asset', registered: null })
  }
  // 台帳にある資産と同じ額が経費にも入っていれば、償却と合わせて二重に経費になっている。
  for (const c of candidates) {
    if (c.kind !== 'expense') continue
    const same = takeLoose((a) => a.acquisitionCost === c.amount)
    if (same) c.registered = { id: same.id, name: same.name }
  }
  return candidates
}

/** 固定資産ではないと確かめた購入を、候補から外す（戻す）。 */
export function setNotAsset(
  db: DataDb,
  fiscalYearId: number,
  entryId: number,
  notAsset: boolean,
): void {
  const others = requireFiscalYear(db, fiscalYearId).notAssets.filter((id) => id !== entryId)
  db.update(fiscalYears)
    .set({ notAssets: notAsset ? [...others, entryId] : others })
    .where(eq(fiscalYears.id, fiscalYearId))
    .run()
}
