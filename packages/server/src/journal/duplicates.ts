import { addDays, daysBetween, type DraftView } from '@kanean/shared'
import { and, eq, gte, inArray, isNull, lte } from 'drizzle-orm'
import type { DataDb } from '../db/router.js'
import {
  accounts,
  fiscalYears,
  journalEntries,
  journalLines,
  rawTransactions,
  subAccounts,
} from '../db/data/schema.js'
import { ignoreRawTransaction } from '../import/rawStatus.js'
import { snapshot, writeAudit } from './audit.js'

/**
 * 取り込んだ明細と同じ取引が、もう帳簿にあるとき。
 * 手で入れた仕訳や、口座を追加する前に入れた仕訳（補助科目が付いていない）と、あとから取り込んだ明細が重なる。
 */

/** 手入力の日付と明細の日付のずれとして見込む日数。 */
const MAX_DAYS = 3

/** 口座の動き1つ。id は、呼び出し側が付ける番号。 */
export interface Movement {
  id: number
  date: string
  accountId: number
  subAccountId: number | null
  side: string
  amount: number
}

/** 取込明細から起こした下書きと、その1行目（取り込んだ口座）。口座間の振替としてまとめた下書きは除く。 */
export const imported = (drafts: readonly DraftView[]) =>
  drafts
    .filter((d) => d.rawId != null && d.source !== 'transfer' && d.lines.length > 0)
    .map((d) => ({ ...d, own: d.lines[0] }))

/** 取込明細から起こした下書きを、口座の動きとして見る。 */
export const movementsOf = (drafts: readonly DraftView[]): Movement[] =>
  imported(drafts).map(({ id, entryDate, own }) => ({
    id,
    date: entryDate,
    accountId: own.accountId,
    subAccountId: own.subAccountId,
    side: own.side,
    amount: own.amount,
  }))

export interface Recorded {
  entryId: number
  date: string
  description: string | null
  /** 記帳してあるほうの補助科目。null なら、どの口座かを決めずに入れてある。 */
  subAccountId: number | null
}

/**
 * 同じ口座・同じ向き・同じ額の仕訳が、その口座の取込とは別に記帳してあるか（手入力、相手口座の明細から確定した振替など）。
 * 1件の仕訳は1件の動きにしか当てない。同じ口座から取り込んだ仕訳は、額が同じでも別の取引なので数えない。
 */
export function findRecorded(db: DataDb, movements: readonly Movement[]): Map<number, Recorded> {
  const found = new Map<number, Recorded>()
  if (movements.length === 0) return found
  const targets = [...movements].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id)

  const refOf = new Map(
    db
      .select({ id: subAccounts.id, ref: subAccounts.linkedAccountRef })
      .from(subAccounts)
      .all()
      .map((s) => [s.id, s.ref]),
  )
  const rows = db
    .select({
      entryId: journalEntries.id,
      date: journalEntries.entryDate,
      description: journalEntries.description,
      accountId: journalLines.accountId,
      subAccountId: journalLines.subAccountId,
      side: journalLines.side,
      amount: journalLines.amount,
      importedFrom: rawTransactions.accountRef,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
    .leftJoin(rawTransactions, eq(rawTransactions.journalEntryId, journalEntries.id))
    .where(
      and(
        inArray(journalLines.accountId, [...new Set(targets.map((t) => t.accountId))]),
        eq(journalEntries.status, 'confirmed'),
        gte(journalEntries.entryDate, addDays(targets[0].date, -MAX_DAYS)),
        lte(journalEntries.entryDate, addDays(targets[targets.length - 1].date, MAX_DAYS)),
      ),
    )
    .all()
  // 振替でまとめた仕訳は両方の口座の明細につながる。どちらかの明細から来ていれば、その口座では「別に記帳」ではない。
  const importedFrom = new Map<number, Set<string>>()
  for (const r of rows)
    if (r.importedFrom)
      importedFrom.set(r.entryId, (importedFrom.get(r.entryId) ?? new Set()).add(r.importedFrom))

  const keyOf = (l: { accountId: number; side: string; amount: number }) =>
    `${l.accountId}:${l.side}:${l.amount}`
  const byAmount = new Map<string, typeof rows>()
  for (const r of rows) byAmount.set(keyOf(r), [...(byAmount.get(keyOf(r)) ?? []), r])
  const used = new Set<number>()
  const daysApart = (a: string, b: string): number => Math.abs(daysBetween(a, b))
  for (const t of targets) {
    const ref = t.subAccountId === null ? null : refOf.get(t.subAccountId)
    const [best] = (byAmount.get(keyOf(t)) ?? [])
      .filter((r) => !used.has(r.entryId) && daysApart(r.date, t.date) <= MAX_DAYS)
      .filter((r) => r.subAccountId === null || r.subAccountId === t.subAccountId)
      .filter((r) => !ref || !importedFrom.get(r.entryId)?.has(ref))
      .sort(
        (a, b) => daysApart(a.date, t.date) - daysApart(b.date, t.date) || a.entryId - b.entryId,
      )
    if (!best) continue
    used.add(best.entryId)
    found.set(t.id, {
      entryId: best.entryId,
      date: best.date,
      description: best.description,
      subAccountId: best.subAccountId,
    })
  }
  return found
}

/**
 * 明細と同じ取引の仕訳のうち、口座（補助科目）を付けずに入れたものを、明細の口座のものにする。
 * 付けないままだと、明細を載せなかったときに、その口座の帳簿の残高だけが足りなくなる。
 * 締めた年度の仕訳は変えない。返すのは、変更の記録の id。
 */
export function giveToAccount(
  db: DataDb,
  pairs: readonly { entryId: number; movement: Movement }[],
): number[] {
  const logIds: number[] = []
  db.transaction((tx) => {
    for (const { entryId, movement: m } of pairs) {
      const line = tx
        .select({ id: journalLines.id })
        .from(journalLines)
        .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
        .innerJoin(fiscalYears, eq(journalEntries.fiscalYearId, fiscalYears.id))
        .where(
          and(
            eq(journalLines.entryId, entryId),
            eq(journalLines.accountId, m.accountId),
            isNull(journalLines.subAccountId),
            eq(journalLines.side, m.side),
            eq(journalLines.amount, m.amount),
            eq(fiscalYears.status, 'open'),
          ),
        )
        .get()
      if (!line || m.subAccountId === null) continue
      const sub = tx
        .select({ name: subAccounts.name, account: accounts.name })
        .from(subAccounts)
        .innerJoin(accounts, eq(subAccounts.accountId, accounts.id))
        .where(eq(subAccounts.id, m.subAccountId))
        .get()!
      const before = snapshot(tx, entryId)
      tx.update(journalLines)
        .set({ subAccountId: m.subAccountId })
        .where(eq(journalLines.id, line.id))
        .run()
      tx.update(journalEntries)
        .set({ updatedAt: new Date().toISOString() })
        .where(eq(journalEntries.id, entryId))
        .run()
      logIds.push(
        writeAudit(tx, {
          targetId: entryId,
          action: 'update',
          before,
          after: snapshot(tx, entryId),
          note: `取り込んだ明細と同じ取引なので、${sub.account}の口座を「${sub.name}」にした`,
        }),
      )
    }
  })
  return logIds
}

/** 確認待ちの明細を、もう記帳してある仕訳と同じ取引として片づける。明細は帳簿に載せず、仕訳のほうをその口座のものにする。 */
export function dropDuplicate(db: DataDb, draftId: number, entryId: number): { logIds: number[] } {
  const raw = db
    .select({ id: rawTransactions.id })
    .from(rawTransactions)
    .where(eq(rawTransactions.journalEntryId, draftId))
    .get()
  const own = db
    .select()
    .from(journalLines)
    .where(and(eq(journalLines.entryId, draftId), eq(journalLines.lineNo, 1)))
    .get()
  if (!raw || !own) throw new Error('取り込んだ明細が見つかりません。一覧を読み直してください')
  return db.transaction(() => {
    ignoreRawTransaction(db, raw.id, '同じ取引が、もう帳簿にあるため')
    return { logIds: giveToAccount(db, [{ entryId, movement: { ...own, date: '' } }]) }
  })
}
