import type {
  AccountReconcile,
  BalanceBreak,
  BalanceDifference,
  OpeningCause,
  ReconcileGap,
  ReconcileReport,
} from '@kanean/shared'
export type { AccountReconcile, BalanceDifference, ReconcileGap, ReconcileReport }
import { and, asc, eq, gte, isNotNull, isNull, lte } from 'drizzle-orm'
import { isFirstOpenYear } from '../closing/openingBalances.js'
import { openFiscalPeriod, openFiscalYears } from '../db/lookups.js'
import { earlierDrafts } from '../closing/earlierDrafts.js'
import type { DataDb } from '../db/router.js'
import {
  accounts,
  journalEntries,
  journalLines,
  openingBalances,
  rawTransactions,
  subAccounts,
} from '../db/data/schema.js'
import { listDrafts } from '../journal/confirm.js'
import {
  findRecorded,
  giveToAccount,
  movementsOf,
  type Movement,
  type Recorded,
} from '../journal/duplicates.js'
import type { ParsedRow } from './types.js'

/**
 * 残高同期・突合（csv-format C-10 / roadmap Phase3・Exit基準3）。見るものは2つ:
 *   (1) 明細どうしのつながり … 取りこぼし（取り込んでいない取引）が無いか
 *   (2) 明細の残高と帳簿の残高 … 二重の記帳・記帳もれ・期首残高の違いが無いか。差が生まれた日まで示す
 *
 * 銀行 CSV の差引残高（running balance）は口座の正本。各行は「取引後残高(post=balance)」と
 * 「符号付き金額（入金:+ / 出金:−）」を持つので、その行の「取引前残高(pre=balance−符号付き金額)」が
 * 確定する。完全な明細では、ある行の pre は必ず別の行の post（直前取引の残高）に一致する
 * （口座の期首＝最初の取引の pre を除く）。
 *
 * そこで post を「供給」・pre を「需要」とし、需要を供給に結びつける（チェーン連結）。需要が
 * どの供給にも結べない行は、その直前に**未取込の取引（取りこぼし）**がある疑い。結べない行は
 * 口座あたり1件（期首）だけが正当で、それ以上は差異として報告する。
 *
 * この方式は**取込順・CSVの並び順（昇順/逆時系列）に依存しない**。銀行CSVが同日内を
 * 新しい順に並べても、複数バッチで同日取引が分かれても、残高そのものでチェーンを辿るため
 * 正常データを誤検知しない。dedup の残余（同日同額同摘要の別取引が再取込と区別できずスキップ）も
 * 残高の不連続として独立に検知する安全網になる。残高列を持たない明細（カード等 balance=null）は対象外。
 *
 * 限界:
 * - 区間の欠落取引の符号付き合計が0（例: +500 と −500 が両方未取込）の場合、残高は連続するため
 *   検知できない（残高差分照合の本質的限界）。
 * - 取りこぼし有無（balanced）と件数の検出は正しいが、同一取引日に未連結行が複数ある場合に
 *   「どの同日行を期首/ギャップとして表示するか」は (date,id) 順のヒューリスティック（同日内は順序
 *   非依存のため）。検出は正しく、表示行の帰属のみ前後し得る＝レビュアーは同日クラスタを疑い窓として見る。
 */

/** 口座残高に対する符号付き増減（入金=+ / 出金=−）。 */
const signedDelta = (direction: string, amount: number): number =>
  direction === 'in' ? amount : -amount

interface Balanced {
  txnDate: string
  amount: number
  direction: string
  /** 残高のある行だけを渡す。 */
  balance?: number | null
}

interface BalanceRow extends Balanced {
  id: number
  accountRef: string
  description: string | null
  journalEntryId: number | null
}

const balanceOf = (r: Balanced): number => r.balance as number
const preOf = (r: Balanced): number => balanceOf(r) - signedDelta(r.direction, r.amount)

/**
 * 1口座の明細（日付昇順）を残高でつなぐ（純関数）。
 * unrooted は直前の取引が見つからない行。endOfDay はその日の終わりの残高（取りこぼしで決まらない日は無い）。
 */
export function linkBalances<T extends Balanced>(
  rows: readonly T[],
): { unrooted: T[]; endOfDay: Map<string, number> } {
  // 供給（直前取引の候補＝post 残高の多重集合）を**取引日昇順で逐次積み上げ**る。各取引日の行を
  // 突合する前にその日の post を供給へ加えることで、「日付的に後の取引を予測元にしない」を保証しつつ
  // 同日内は順序非依存（CSVの並び順・複数バッチに依存しない）に保つ。
  const supply = new Map<number, number>()
  const unrooted: T[] = []
  const endOfDay = new Map<string, number>()
  let previousEnd: number | undefined
  for (let i = 0; i < rows.length;) {
    const date = rows[i].txnDate
    const day: T[] = []
    // 同一取引日の post をまとめて供給へ（同日内は相互に直前取引になり得る）。
    for (; i < rows.length && rows[i].txnDate === date; i++) {
      day.push(rows[i])
      supply.set(balanceOf(rows[i]), (supply.get(balanceOf(rows[i])) ?? 0) + 1)
    }
    // 同一取引日の各行の pre を供給（=当日まで）へ結びつける。結べなければ未連結＝取りこぼしの疑い。
    for (const r of day) {
      const available = supply.get(preOf(r)) ?? 0
      if (available > 0)
        supply.set(preOf(r), available - 1) // 直前取引が存在＝連結
      else unrooted.push(r)
    }
    // その日の中で次の取引の出発点にならなかった残高が、その日の終わり。1つも残らなければ、動いて元に戻った日。
    const rest = day.map(balanceOf)
    for (const r of day) if (rest.includes(preOf(r))) rest.splice(rest.indexOf(preOf(r)), 1)
    if (rest.length === 1) previousEnd = rest[0]
    if (rest.length <= 1 && previousEnd !== undefined) endOfDay.set(date, previousEnd)
  }
  return { unrooted, endOfDay }
}

/**
 * これから取り込む明細が、取込済みの明細の続きになっているか（純関数）。つながらなければ、そのところを返す。
 * 残高の列が無い明細や、はじめての取り込みでは、比べるものが無いので null。
 */
export function balanceBreak(
  known: readonly Balanced[],
  incoming: readonly Balanced[],
): BalanceBreak | null {
  if (known.length === 0 || incoming.length === 0) return null
  const byDate = (rows: readonly Balanced[]) =>
    [...rows].sort((a, b) => a.txnDate.localeCompare(b.txnDate))
  const rows = [byDate(known), byDate(incoming)]
  const all = linkBalances(byDate([...known, ...incoming])).unrooted
  if (all.length <= linkBalances(rows[0]).unrooted.length) return null
  // はじめの1件は、前の取引が無くて当たり前。それより後の、相手の側の残高につながらない行を示す。
  for (const next of all.slice(1)) {
    const [before] = rows
      .filter((side) => !side.includes(next))
      .flatMap((side) =>
        [...linkBalances(side).endOfDay].filter(([date]) => date <= next.txnDate).slice(-1),
      )
    if (before)
      return {
        date: before[0],
        balance: before[1],
        nextDate: next.txnDate,
        nextBalance: preOf(next),
      }
  }
  return null
}

/** {@link balanceBreak} を、口座の取込済みの明細と比べて行う。取込済みと同じ行と、開いている年度の外の行は見ない。 */
export function breakBefore(
  db: DataDb,
  accountRef: string,
  rows: readonly ParsedRow[],
): BalanceBreak | null {
  const period = openFiscalPeriod(db)
  const known = db
    .select({
      txnDate: rawTransactions.txnDate,
      amount: rawTransactions.amount,
      direction: rawTransactions.direction,
      balance: rawTransactions.balance,
      dedupHash: rawTransactions.dedupHash,
    })
    .from(rawTransactions)
    .where(eq(rawTransactions.accountRef, accountRef))
    .all()
  const taken = new Set(known.map((r) => r.dedupHash))
  const inPeriod = (date: string): boolean =>
    period !== undefined && date >= period.startDate && date <= period.endDate
  return balanceBreak(
    known.filter((r) => r.balance !== null),
    rows.filter((r) => r.balance != null && !taken.has(r.dedupHash) && inPeriod(r.txnDate)),
  )
}

/**
 * 1つの口座の、年度の中の帳簿の動き。
 * earlier は、締めていない前の年度に残っている確認待ちの分。確定すれば、この年度の開始残高（暫定値）に入る。
 */
function bookMovements(db: DataDb, year: BookYear, subAccountId: number, earlier: number) {
  const opening = db
    .select()
    .from(openingBalances)
    .where(
      and(
        eq(openingBalances.fiscalYearId, year.id),
        eq(openingBalances.subAccountId, subAccountId),
      ),
    )
    .all()
    .reduce((s, o) => s + (o.side === 'debit' ? o.amount : -o.amount), 0)
  const moves = db
    .select({
      entryId: journalEntries.id,
      date: journalEntries.entryDate,
      description: journalEntries.description,
      status: journalEntries.status,
      side: journalLines.side,
      amount: journalLines.amount,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
    .where(
      and(eq(journalLines.subAccountId, subAccountId), eq(journalEntries.fiscalYearId, year.id)),
    )
    .all()
    .map((m) => ({ ...m, delta: m.side === 'debit' ? m.amount : -m.amount }))
  /** その日の終わりの残高。 */
  const balanceAt = (date: string, withDrafts: boolean): number =>
    moves.reduce(
      (s, m) => (m.date <= date && (withDrafts || m.status === 'confirmed') ? s + m.delta : s),
      opening + (withDrafts ? earlier : 0),
    )
  return { opening: opening + earlier, moves, balanceAt }
}

/**
 * 明細の残高と、確認待ちまで含めた帳簿の残高の差が、いつ生まれたか。
 * 振替の日付のずれのように、数日で打ち消し合う差は原因ではないので落とす。
 */
function balanceDifferences(
  rows: readonly BalanceRow[],
  endOfDay: ReadonlyMap<string, number>,
  book: ReturnType<typeof bookMovements>,
  unsplit: ReadonlyMap<number, Recorded>,
): BalanceDifference[] {
  const first = rows[0]
  const dayOfFirst = rows.filter((r) => r.txnDate === first.txnDate)
  const firstEnd = endOfDay.get(first.txnDate)
  const imported = new Set(rows.map((r) => r.journalEntryId))
  const differences: BalanceDifference[] = []
  let known = 0
  const note = (date: string | null, difference: number) => {
    const amount = difference - known
    if (amount === 0) return
    known = difference
    const opposite = differences.findIndex((d) => d.amount === -amount)
    if (opposite >= 0) {
      differences.splice(opposite, 1)
      return
    }
    const extra = book.moves.find(
      (m) => m.date === date && m.delta === -amount && !imported.has(m.entryId),
    )
    const unbooked = rows.find(
      (r) =>
        r.txnDate === date &&
        r.journalEntryId === null &&
        signedDelta(r.direction, r.amount) === amount,
    )
    const same = unbooked && unsplit.get(unbooked.id)
    const cause = extra
      ? ({ kind: 'entry', id: extra.entryId, description: extra.description } as const)
      : same
        ? ({ kind: 'unsplit', id: same.entryId, description: same.description } as const)
        : unbooked
          ? ({ kind: 'raw', id: unbooked.id, description: unbooked.description } as const)
          : null
    differences.push({ date, amount, cause })
  }
  if (firstEnd !== undefined) {
    const start = firstEnd - dayOfFirst.reduce((s, r) => s + signedDelta(r.direction, r.amount), 0)
    const before = book.moves.reduce(
      (s, m) => (m.date < first.txnDate ? s + m.delta : s),
      book.opening,
    )
    note(null, start - before)
  }
  // 帳簿にだけある取引の日も見る。明細の無い日の残高は、直前の明細の日から変わらない。
  const last = rows[rows.length - 1].txnDate
  const dates = [...new Set([...rows.map((r) => r.txnDate), ...book.moves.map((m) => m.date)])]
    .filter((d) => d >= first.txnDate && d <= last)
    .sort()
  let statement: number | undefined
  for (const date of dates) {
    statement = endOfDay.get(date) ?? statement
    if (statement !== undefined) note(date, statement - book.balanceAt(date, true))
  }
  return differences
}

/**
 * 最初の明細より前から残高が違うときの、開始残高の直し方。
 * 最初の明細が年のはじめの月になければ、その前の明細を取り込んでいないかもしれないので、明細に合わせるとは言わない。
 */
function openingCause(
  db: DataDb,
  year: BookYear,
  {
    accountId,
    books,
    amount,
    firstDate,
  }: { accountId: number; books: number; amount: number; firstDate: string },
): OpeningCause {
  const unsplit = db
    .select({ side: openingBalances.side, amount: openingBalances.amount })
    .from(openingBalances)
    .where(
      and(
        eq(openingBalances.fiscalYearId, year.id),
        eq(openingBalances.accountId, accountId),
        isNull(openingBalances.subAccountId),
      ),
    )
    .all()
    .reduce((sum, o) => sum + (o.side === 'debit' ? o.amount : -o.amount), 0)
  const fromStart = firstDate.slice(0, 7) === year.startDate.slice(0, 7)
  const covers =
    unsplit === amount ||
    (fromStart && Math.sign(unsplit) === Math.sign(amount) && Math.abs(unsplit) > Math.abs(amount))
  // あとの年度の開始残高は、前の年度を締めるまで自動で作られる。
  const editable = openFiscalYears(db)[0]?.id === year.id
  const fix =
    editable && covers ? 'unsplit' : fromStart && isFirstOpenYear(db, year.id) ? 'set' : null
  return { kind: 'opening', firstDate, books, statement: books + amount, fix }
}

export interface BookYear {
  id: number
  startDate: string
  endDate: string
}

/** 仕訳になっていない明細と、それと同じ取引の、口座（補助科目）を付けずに入れた仕訳。 */
function unsplitEntries(
  db: DataDb,
  account: { accountId: number; subAccountId: number },
  rows: readonly BalanceRow[],
) {
  const movements = rows
    .filter((r) => r.journalEntryId === null)
    .map((r): Movement => ({
      id: r.id,
      date: r.txnDate,
      ...account,
      side: r.direction === 'in' ? 'debit' : 'credit',
      amount: r.amount,
    }))
  const found = new Map([...findRecorded(db, movements)].filter(([, r]) => r.subAccountId === null))
  return {
    found,
    pairs: movements.flatMap((movement) =>
      found.has(movement.id) ? [{ movement, entryId: found.get(movement.id)!.entryId }] : [],
    ),
  }
}

/** 口座（補助科目）を付けずに入れた、明細と同じ取引の仕訳を、その口座のものにする。返すのは、変更の記録の id。 */
export function adoptUnsplit(db: DataDb, year: BookYear, subAccountId: number): number[] {
  const sub = db
    .select({ accountId: subAccounts.accountId, ref: subAccounts.linkedAccountRef })
    .from(subAccounts)
    .where(eq(subAccounts.id, subAccountId))
    .get()
  if (!sub?.ref) throw new Error('口座が見つかりません')
  const rows = db
    .select()
    .from(rawTransactions)
    .where(
      and(
        eq(rawTransactions.accountRef, sub.ref),
        gte(rawTransactions.txnDate, year.startDate),
        lte(rawTransactions.txnDate, year.endDate),
      ),
    )
    .all()
  return giveToAccount(
    db,
    unsplitEntries(db, { accountId: sub.accountId, subAccountId }, rows).pairs,
  )
}

/** 選んだ年度の、口座ごとの突合。明細のつながりは前の年度の行から続けて見る。 */
export function reconcileBalances(db: DataDb, year: BookYear): ReconcileReport {
  const rows = db
    .select({
      id: rawTransactions.id,
      accountRef: rawTransactions.accountRef,
      txnDate: rawTransactions.txnDate,
      amount: rawTransactions.amount,
      direction: rawTransactions.direction,
      balance: rawTransactions.balance,
      description: rawTransactions.description,
      journalEntryId: rawTransactions.journalEntryId,
    })
    .from(rawTransactions)
    .where(and(isNotNull(rawTransactions.balance), lte(rawTransactions.txnDate, year.endDate)))
    // (date,id) 昇順は期首の決定とギャップ報告順の安定化のためだけに使う（連結判定は順序非依存）。
    .orderBy(asc(rawTransactions.accountRef), asc(rawTransactions.txnDate), asc(rawTransactions.id))
    .all()

  const byAccount = new Map<string, BalanceRow[]>()
  for (const r of rows) {
    const list = byAccount.get(r.accountRef)
    if (list) list.push(r)
    else byAccount.set(r.accountRef, [r])
  }
  const linked = new Map(
    db
      .select({
        ref: subAccounts.linkedAccountRef,
        subAccountId: subAccounts.id,
        name: subAccounts.name,
        accountId: accounts.id,
        accountName: accounts.name,
      })
      .from(subAccounts)
      .innerJoin(accounts, eq(subAccounts.accountId, accounts.id))
      .where(isNotNull(subAccounts.linkedAccountRef))
      .all()
      .map((s) => [s.ref, s]),
  )

  /** 確認待ちのうち、もう記帳してある取引と重なるものの、口座（補助科目）ごとの件数。 */
  const duplicates = new Map<number | null, number>()
  const before = openFiscalYears(db).filter((y) => y.startDate < year.startDate)
  const waiting = movementsOf(listDrafts(db, [...before.map((y) => y.id), year.id]))
  const recorded = findRecorded(db, waiting)
  for (const { id, date, subAccountId } of waiting)
    if (recorded.has(id) && date >= year.startDate)
      duplicates.set(subAccountId, (duplicates.get(subAccountId) ?? 0) + 1)
  // 前の年度の確認待ちのうち、同じ口座でもう記帳してあるものは、載せないほうの分なので数えない。
  const twice = waiting
    .filter(
      ({ id, subAccountId }) =>
        subAccountId !== null && recorded.get(id)?.subAccountId === subAccountId,
    )
    .map((d) => d.id)
  const earlier = new Map(earlierDrafts(db, year, twice).map((d) => [d.subAccountId, d.amount]))

  const reconciled: AccountReconcile[] = []
  for (const [accountRef, list] of byAccount) {
    const { unrooted, endOfDay } = linkBalances(list)
    const own = list.filter((r) => r.txnDate >= year.startDate)
    if (own.length === 0) continue
    // unrooted は (date,id) 昇順。先頭1件は口座期首として正当、残りが取りこぼしの疑い。
    const gaps: ReconcileGap[] = unrooted
      .slice(1)
      .filter((r) => r.txnDate >= year.startDate)
      .map((r) => ({
        date: r.txnDate,
        description: r.description,
        expectedPrevBalance: preOf(r),
        balance: balanceOf(r),
        delta: signedDelta(r.direction, r.amount),
      }))
    const last = own[own.length - 1]
    const sub = linked.get(accountRef)
    const earlierDrafts = (sub && earlier.get(sub.subAccountId)) ?? 0
    const book = sub && bookMovements(db, year, sub.subAccountId, earlierDrafts)
    const bookBalance = book ? book.balanceAt(last.txnDate, false) : null
    const unsplit = sub && unsplitEntries(db, sub, own)
    reconciled.push({
      accountRef,
      accountId: sub?.accountId ?? null,
      subAccountId: sub?.subAccountId ?? null,
      label: sub ? `${sub.accountName}/${sub.name}` : accountRef,
      rowCount: own.length,
      lastDate: last.txnDate,
      lastBalance: endOfDay.get(last.txnDate) ?? balanceOf(last),
      bookBalance,
      draftAmount:
        book && bookBalance !== null ? book.balanceAt(last.txnDate, true) - bookBalance : 0,
      earlierDrafts,
      duplicateDrafts: sub ? (duplicates.get(sub.subAccountId) ?? 0) : 0,
      unsplitEntries: unsplit?.pairs.length ?? 0,
      differences: book
        ? balanceDifferences(own, endOfDay, book, unsplit!.found).map((d) =>
            d.date === null
              ? {
                  ...d,
                  cause: openingCause(db, year, {
                    accountId: sub.accountId,
                    books: book.opening,
                    amount: d.amount,
                    firstDate: own[0].txnDate,
                  }),
                }
              : d,
          )
        : [],
      gaps,
      balanced: gaps.length === 0,
    })
  }
  // 口座を登録した順。連携を外した口座は後ろ。
  reconciled.sort(
    (a, b) =>
      (a.subAccountId ?? Infinity) - (b.subAccountId ?? Infinity) ||
      a.accountRef.localeCompare(b.accountRef),
  )
  return { accounts: reconciled }
}
