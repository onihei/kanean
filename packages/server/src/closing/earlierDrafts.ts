import { and, eq, inArray, sql } from 'drizzle-orm'
import { journalEntries, journalLines } from '../db/data/schema.js'
import { openFiscalYears } from '../db/lookups.js'
import type { DataDb } from '../db/router.js'

export interface EarlierDraft {
  accountId: number
  subAccountId: number | null
  /** 借方 − 貸方。 */
  amount: number
}

/**
 * 締めていない前の年度に残っている確認待ちを確定すると、残高が動く額（科目と補助科目ごと）。
 * 翌年度の開始残高（暫定値）は、確定した仕訳だけで作る。年明けは前の年の確認待ちが残っているのがふつうなので、
 * 残高が合うかや、マイナスかを見るときは、この分を足して見る。except の仕訳は除く。
 */
export function earlierDrafts(
  db: DataDb,
  year: { startDate: string },
  except: readonly number[] = [],
): EarlierDraft[] {
  const before = openFiscalYears(db).filter((y) => y.startDate < year.startDate)
  if (before.length === 0) return []
  const skipped = new Set(except)
  const totals = new Map<string, EarlierDraft>()
  for (const { entryId, accountId, subAccountId, amount } of db
    .select({
      entryId: journalLines.entryId,
      accountId: journalLines.accountId,
      subAccountId: journalLines.subAccountId,
      amount: sql<number>`case when ${journalLines.side} = 'debit' then ${journalLines.amount} else -${journalLines.amount} end`,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
    .where(
      and(
        inArray(
          journalEntries.fiscalYearId,
          before.map((y) => y.id),
        ),
        eq(journalEntries.status, 'draft'),
      ),
    )
    .all()) {
    if (skipped.has(entryId)) continue
    const key = `${accountId}/${subAccountId}`
    totals.set(key, { accountId, subAccountId, amount: (totals.get(key)?.amount ?? 0) + amount })
  }
  return [...totals.values()]
}
