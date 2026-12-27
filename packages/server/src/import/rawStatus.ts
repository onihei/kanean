import type {
  RawListFilter,
  RawState,
  RawTransactionListResponse,
  RawTransactionView,
} from '@kanean/shared'
export type { RawTransactionView }
import { and, desc, eq, gt, gte, lt, lte, or, sql, type SQL } from 'drizzle-orm'
import type { DataDb } from '../db/router.js'
import {
  importBatches,
  journalEntries,
  journalLines,
  rawTransactions,
  subAccounts,
} from '../db/data/schema.js'
import { containsText, everyWord } from '../db/like.js'
import { getOpenFiscalYear, requireOpenYearOn } from '../db/lookups.js'
import { updateLineAccount } from '../journal/confirm.js'
import { deleteEntry } from '../journal/entries.js'
import { journalizeRawById } from '../journal/journalize.js'
import type { FiscalPeriod } from '../journal/fiscalPeriod.js'
import { resolveCounters } from '../reports/ledgers.js'

/**
 * 取込明細（raw_transactions）の状態ライフサイクル（roadmap Phase3「未確定明細の溜め込み強化」）。
 *
 * 状態（data-model §2.10.2）:
 * - pending: 取込済み・未仕訳（draft 削除で戻ってくる過渡状態含む）
 * - journalized: draft または confirmed の仕訳に紐づく
 * - ignored: 利用者が「事業の取引でない／計上しない」と判断して退避（レビュー待ち行列から除外）
 *
 * ignored はスキーマに定義されていたが配線が無かった（dead scaffolding）。ここで退避/復帰/可視化を配線する。
 * 会計期間ゲート（C-8）で翌期分はそもそも取り込まれない（保留しない）ため、ignored は期間内明細の除外専用。
 */

/** 1ページの既定の件数。 */
const LIST_LIMIT = 500

// 状態・年スコープ・応答の wire 型は shared（api/imports.ts）が正（issue #245。フィールドのドリフトを型検査で止める）。
export interface RawListOptions extends RawListFilter {
  /** years='open' のときに絞り込む年度の期間（省略時は既定の年度）。 */
  period?: FiscalPeriod
}

/** 明細がどこまで記帳されたか。 */
const stateOf = (r: { status: string; entryStatus: string | null }): RawState =>
  r.status === 'journalized'
    ? r.entryStatus === 'confirmed'
      ? 'confirmed'
      : 'draft'
    : (r.status as 'pending' | 'ignored')

function statusCondition(status: RawListFilter['status']): SQL | undefined {
  if (!status) return undefined
  if (status === 'draft' || status === 'confirmed')
    return and(eq(rawTransactions.status, 'journalized'), eq(journalEntries.status, status))
  return eq(rawTransactions.status, status)
}

const textCondition = (q: string): SQL | undefined =>
  everyWord(q, (word, amount) =>
    or(
      containsText(rawTransactions.description, word),
      amount === null ? undefined : eq(rawTransactions.amount, amount),
    ),
  )

/** 取込明細の一覧。新しい順。件数と金額は、ページに分ける前の絞り込み全体の値。 */
export function listRawTransactions(
  db: DataDb,
  opts: RawListOptions = {},
): RawTransactionListResponse {
  const { status, years = 'open', limit = LIST_LIMIT, offset = 0 } = opts
  // 年スコープは年度の日付範囲で決める（raw_transactions に fiscal_year_id は持たない）。
  // 会計年度が無ければ絞らない（万一残っていたときに見えなくなる方が悪い）。
  const period: FiscalPeriod | undefined =
    years === 'all' ? undefined : (opts.period ?? getOpenFiscalYear(db))
  const inYear =
    period &&
    and(
      gte(rawTransactions.txnDate, period.startDate),
      lte(rawTransactions.txnDate, period.endDate),
    )
  const outOfYear =
    period &&
    or(lt(rawTransactions.txnDate, period.startDate), gt(rawTransactions.txnDate, period.endDate))
  const common = and(
    opts.accountRef ? eq(rawTransactions.accountRef, opts.accountRef) : undefined,
    opts.q ? textCondition(opts.q) : undefined,
    opts.from ? gte(rawTransactions.txnDate, opts.from) : undefined,
    opts.to ? lte(rawTransactions.txnDate, opts.to) : undefined,
  )

  const groups = (cond: SQL | undefined) =>
    db
      .select({
        status: rawTransactions.status,
        entryStatus: journalEntries.status,
        direction: rawTransactions.direction,
        count: sql<number>`count(*)`,
        amount: sql<number>`sum(${rawTransactions.amount})`,
      })
      .from(rawTransactions)
      .leftJoin(journalEntries, eq(rawTransactions.journalEntryId, journalEntries.id))
      .where(cond)
      .groupBy(rawTransactions.status, journalEntries.status, rawTransactions.direction)
      .all()
  const counts: Record<RawState, number> = { draft: 0, confirmed: 0, ignored: 0, pending: 0 }
  let total = 0
  const amounts = { in: 0, out: 0 }
  for (const g of groups(and(common, inYear))) {
    const state = stateOf(g)
    counts[state] += g.count
    if (status && status !== state && status !== g.status) continue
    total += g.count
    amounts[g.direction as 'in' | 'out'] += g.amount
  }
  const outOfYearTotal = outOfYear
    ? groups(and(common, statusCondition(status), outOfYear)).reduce((n, g) => n + g.count, 0)
    : 0

  const rows = db
    .select({
      id: rawTransactions.id,
      txnDate: rawTransactions.txnDate,
      amount: rawTransactions.amount,
      direction: rawTransactions.direction,
      description: rawTransactions.description,
      balance: rawTransactions.balance,
      status: rawTransactions.status,
      sourceType: importBatches.sourceType,
      accountRef: rawTransactions.accountRef,
      accountLabel: subAccounts.name,
      journalEntryId: rawTransactions.journalEntryId,
      entryStatus: journalEntries.status,
      settlementRawId: rawTransactions.settlementRawId,
    })
    .from(rawTransactions)
    .innerJoin(importBatches, eq(rawTransactions.batchId, importBatches.id))
    .leftJoin(journalEntries, eq(rawTransactions.journalEntryId, journalEntries.id))
    .leftJoin(subAccounts, eq(rawTransactions.accountRef, subAccounts.linkedAccountRef))
    .where(and(common, statusCondition(status), inYear))
    .orderBy(desc(rawTransactions.txnDate), desc(rawTransactions.id))
    .limit(limit)
    .offset(offset)
    .all()
  const counterOf = resolveCounters(
    db,
    rows.flatMap((r) => r.journalEntryId ?? []),
  )
  return {
    rawTransactions: rows.map(({ settlementRawId, ...r }): RawTransactionView => {
      const direction = r.direction as 'in' | 'out'
      const counter =
        r.journalEntryId === null
          ? null
          : counterOf(r.journalEntryId, direction === 'in' ? 'debit' : 'credit')
      return {
        ...r,
        direction,
        counterAccount: counter?.account ?? null,
        counterSubAccount: counter?.sub ?? null,
        transfer: settlementRawId !== null,
      }
    }),
    total,
    totalIn: amounts.in,
    totalOut: amounts.out,
    counts,
    truncated: offset + rows.length < total,
    outOfYearTotal,
  }
}

/**
 * 明細を ignored（退避）にする。
 * - draft 仕訳が紐づく場合はその draft を削除（監査ログ delete・取込明細は pending へ戻る）してから ignored にする。
 * - confirmed 仕訳が紐づく場合は拒否（先に確定取消/削除が必要。確定済み帳簿を黙って崩さない）。
 * - 既に ignored なら no-op（冪等）。
 */
export function ignoreRawTransaction(db: DataDb, rawId: number, note?: string | null): void {
  const raw = db.select().from(rawTransactions).where(eq(rawTransactions.id, rawId)).all()[0]
  if (!raw) throw new Error(`取込明細 ${rawId} が見つかりません`)
  if (raw.status === 'ignored') return
  // 名寄せ済み（口座間振替）の明細は単独で除外できない。片側だけ ignored 化すると相手側の settlement_raw_id が
  // 宙吊りになり整合が崩れる（二重計上の再発・片側の会計消失）。先に名寄せ（振替）を解除させる。
  if (raw.settlementRawId != null)
    throw new Error('口座間の振替にまとめた明細です。先に振替をやめて2件に戻してください')
  const { journalEntryId } = raw
  const entry =
    journalEntryId === null
      ? undefined
      : db.select().from(journalEntries).where(eq(journalEntries.id, journalEntryId)).all()[0]
  if (entry?.status === 'confirmed')
    throw new Error('確定した仕訳がある明細です。先に仕訳の確定を取り消してください')
  db.transaction((tx) => {
    if (entry) deleteEntry(db, entry.id, note ?? '取り込んだ明細を、帳簿に載せないことにしたため')
    tx.update(rawTransactions)
      .set({ status: 'ignored', journalEntryId: null })
      .where(eq(rawTransactions.id, rawId))
      .run()
  })
}

/**
 * 退避した明細か、仕訳を削除して仕訳の無くなった明細を、もう一度 draft 仕訳にする。
 * counter は、退避する前に選んであった相手の科目（「元に戻す」で、選んだ科目まで戻す）。
 */
export function restoreRawTransaction(
  db: DataDb,
  rawId: number,
  counter?: { accountId: number; subAccountId: number | null; taxCategoryId: number | null },
): void {
  const raw = db.select().from(rawTransactions).where(eq(rawTransactions.id, rawId)).all()[0]
  if (!raw) throw new Error(`取込明細 ${rawId} が見つかりません`)
  if (raw.status === 'journalized')
    throw new Error('仕訳のある明細です（仕訳に戻せるのは、除外した明細と仕訳の無い明細だけです）')
  // 会計期間ゲート（[[journal]]）を書込みの前に当てる。繰越を跨いで残った過年度の明細を復帰すると、
  // 自分の会計年度の範囲外に立つ仕訳ができる。仕訳化側にも同じゲートがある（下の catch は二重の壁）。
  requireOpenYearOn(db, raw.txnDate, '取込明細の日付')
  db.transaction((tx) => {
    tx.update(rawTransactions).set({ status: 'pending' }).where(eq(rawTransactions.id, rawId)).run()
    journalizeRawById(db, rawId)
    if (!counter) return
    const line = tx
      .select({ id: journalLines.id })
      .from(journalLines)
      .innerJoin(rawTransactions, eq(rawTransactions.journalEntryId, journalLines.entryId))
      .where(and(eq(rawTransactions.id, rawId), eq(journalLines.lineNo, 2)))
      .get()
    if (line) updateLineAccount(tx, line.id, counter)
  })
}
