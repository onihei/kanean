import type { RolloverResult, RolloverPrecheck } from '@kanean/shared'
export type { RolloverResult, RolloverPrecheck }
import { and, asc, eq, gt, gte, lte, sql } from 'drizzle-orm'
import { yen } from '@kanean/shared'
import type { DataDb, DataTx } from '../db/router.js'
import {
  accounts,
  fiscalYears,
  openingBalances,
  rawTransactions,
  subAccounts,
} from '../db/data/schema.js'
import { openFiscalYears, requireFiscalYear, type FiscalYearRow } from '../db/lookups.js'
import { copyProrationSettings } from '../proration/proration.js'
import { balanceSheet } from '../reports/reports.js'
import { nextYearProfile } from '../taxreturn/profile.js'
import { carryForwardBalances, replaceOpeningBalances } from './carryForward.js'

/**
 * 会計年度の開始・締め・締めの取消（accounting-spec §1.3 / §5.2）。
 *
 * - 翌年度は、前年度を締める前に始められる（openNextFiscalYear）。締めるまで開始残高は暫定値
 * - 締める（executeRollover）と、開始残高を確定し、締めた年度の仕訳は変更できなくなる
 * - どの操作も db.transaction で原子化する（途中失敗で中途半端な繰越を残さない）
 *
 * legalRisk:high — 締めは確定操作。API は {confirm:true} を要求し、税理士サインオフ後の実行を促す。
 */

/** 翌期（当期末日の翌日〜その暦年末12/31）の日付。個人は暦年原則。 */
function nextYearDates(endDate: string): { start: string; end: string } {
  const d = new Date(`${endDate}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + 1)
  const start = d.toISOString().slice(0, 10)
  return { start, end: `${start.slice(0, 4)}-12-31` }
}

/**
 * 当期（open 年度の日付範囲）に未処理のまま残っている取込明細を数える（read-only）。
 *
 * 繰越そのものは止めない。`ignored` は利用者が意図して残す状態であり、阻却条件にすると繰越が詰まる。
 * ただし繰越を跨ぐと会計期間ゲート（[[journal]]）でこれらは仕訳化できなくなるため、確定の前に知らせる。
 */
export function rolloverPrecheck(db: DataDb, fiscalYearId: number): RolloverPrecheck {
  const fy = requireFiscalYear(db, fiscalYearId)
  const countByStatus = (status: string): number =>
    db
      .select({ c: sql<number>`count(*)` })
      .from(rawTransactions)
      .where(
        and(
          eq(rawTransactions.status, status),
          gte(rawTransactions.txnDate, fy.startDate),
          lte(rawTransactions.txnDate, fy.endDate),
        ),
      )
      .all()[0].c
  return {
    unprocessedRaw: { pending: countByStatus('pending'), ignored: countByStatus('ignored') },
  }
}

/**
 * 次の会計年度を開く。開始残高は、直前の年度の残高から作る。
 * 直前の年度は**締めずに**続けられる（年明けに翌年の取引を入れながら、前年の決算を進めるため）。
 * 直前の年度を締めるまで、開始残高は暫定値として前年度に合わせて動く（closing/carryForward）。
 */
export function openNextFiscalYear(db: DataDb, now = new Date()): FiscalYearRow {
  const years = db.select().from(fiscalYears).orderBy(asc(fiscalYears.startDate)).all()
  const latest = years.at(-1)
  if (!latest) throw new Error('会計年度がまだありません（最初の会計年度を作成してください）')
  if (years.filter((y) => y.status === 'open').length > 1) {
    throw new Error(
      `${yearLabel(years.find((y) => y.status === 'open')!)}を締めてから、次の年度を始めてください`,
    )
  }
  const { rows } = carryForwardBalances(db, latest.id)
  return db.transaction((tx) => {
    const next = appendFiscalYear(tx, latest, now)
    replaceOpeningBalances(tx, next.id, rows)
    return next
  })
}

/** 年度の次の年度の行を作る。申告のしかたと家事按分の割合は、前の年度のものを写す。開始残高は入れない。 */
export function appendFiscalYear(
  tx: DataDb | DataTx,
  prior: FiscalYearRow,
  now = new Date(),
): FiscalYearRow {
  const { start, end } = nextYearDates(prior.endDate)
  const [next] = tx
    .insert(fiscalYears)
    .values({
      ...nextYearProfile(prior),
      startDate: start,
      endDate: end,
      status: 'open',
      createdAt: now.toISOString(),
    })
    .returning()
    .all()
  copyProrationSettings(tx, prior.id, next.id)
  return next
}

const yearLabel = (fy: { startDate: string }): string => `${fy.startDate.slice(0, 4)}年度`

/**
 * 年度を締める。翌年度が無ければ作り、開始残高をこの年度の残高で確定する。
 * 翌年度にもう仕訳があってもよい（開始残高は仕訳とは別に持つ）。締めるのは古い年度から順に限る。
 */
export function executeRollover(db: DataDb, currentFyId: number): RolloverResult {
  const fy = requireFiscalYear(db, currentFyId)
  if (fy.status !== 'open') throw new Error(`${yearLabel(fy)}は、もう締めてあります`)
  const earlier = openFiscalYears(db).find((y) => y.startDate < fy.startDate)
  if (earlier) throw new Error(`先に${yearLabel(earlier)}を締めてください`)

  // 最重要ガード: 当期の貸借不一致を翌期に持ち越さない。
  const bs = balanceSheet(db, currentFyId)
  if (!bs.balanced)
    throw new Error(
      '当期の貸借が一致していないため繰越できません（開始残高・仕訳を確認してください）',
    )

  const { nextMotoire, rows } = carryForwardBalances(db, currentFyId)
  return db.transaction((tx) => {
    const next =
      tx
        .select()
        .from(fiscalYears)
        .where(eq(fiscalYears.startDate, nextYearDates(fy.endDate).start))
        .all()[0] ?? appendFiscalYear(tx, fy)
    replaceOpeningBalances(tx, next.id, rows)
    tx.update(fiscalYears).set({ status: 'closed' }).where(eq(fiscalYears.id, currentFyId)).run()
    return { nextFiscalYearId: next.id, nextMotoire: yen(nextMotoire), generated: rows.length }
  })
}

/**
 * 締めを取り消すと、翌年度の開始残高はこの年度の残高に合わせ直される。翌年度の開始残高のうち、
 * 手で直してあって、そのとき元に戻る科目の名前を返す。
 */
export function openingEdits(db: DataDb, fyId: number): string[] {
  const fy = requireFiscalYear(db, fyId)
  const next = db
    .select()
    .from(fiscalYears)
    .where(gt(fiscalYears.startDate, fy.startDate))
    .orderBy(asc(fiscalYears.startDate))
    .limit(1)
    .get()
  if (!next) return []
  const amounts = (
    rows: readonly {
      accountId: number
      subAccountId: number | null
      side: string
      amount: number
    }[],
  ) =>
    new Map(
      rows.map((r) => [
        `${r.accountId}/${r.subAccountId ?? ''}`,
        r.side === 'debit' ? r.amount : -r.amount,
      ]),
    )
  const now = amounts(
    db.select().from(openingBalances).where(eq(openingBalances.fiscalYearId, next.id)).all(),
  )
  const carried = amounts(carryForwardBalances(db, fyId).rows)
  const accountName = new Map(
    db
      .select({ id: accounts.id, name: accounts.name })
      .from(accounts)
      .all()
      .map((a) => [String(a.id), a.name]),
  )
  const subName = new Map(
    db
      .select({ id: subAccounts.id, name: subAccounts.name })
      .from(subAccounts)
      .all()
      .map((s) => [String(s.id), s.name]),
  )
  return [...new Set([...now.keys(), ...carried.keys()])]
    .filter((key) => (now.get(key) ?? 0) !== (carried.get(key) ?? 0))
    .map((key) => {
      const [accountId, subId] = key.split('/')
      return [accountName.get(accountId), subName.get(subId)].filter(Boolean).join('／')
    })
}

/**
 * 締めを取り消して、年度を開き直す。翌年度は残し、その開始残高は再び暫定値になる
 * （この年度の残高に合わせて作り直される）。取り消すのは新しい年度から順に限る。
 */
export function reopenFiscalYear(db: DataDb, fyId: number): void {
  const fy = requireFiscalYear(db, fyId)
  if (fy.status !== 'closed') throw new Error(`${yearLabel(fy)}は、まだ締めていません`)
  const laterClosed = db
    .select()
    .from(fiscalYears)
    .where(and(gt(fiscalYears.startDate, fy.startDate), eq(fiscalYears.status, 'closed')))
    .orderBy(asc(fiscalYears.startDate))
    .all()
    .at(-1)
  if (laterClosed) throw new Error(`先に${yearLabel(laterClosed)}の締めを取り消してください`)
  db.update(fiscalYears).set({ status: 'open' }).where(eq(fiscalYears.id, fyId)).run()
}
