import type { PersonalPayment } from '@kanean/shared'
export type { PersonalPayment }
import { and, eq } from 'drizzle-orm'
import { yen } from '@kanean/shared'
import type { DataDb } from '../db/router.js'
import { journalEntries, journalLines, subAccounts } from '../db/data/schema.js'
import { findAccountIdByName } from '../db/lookups.js'
import { personalPaymentOf } from '../journal/merchants.js'

/** 事業主貸に入っている支払いのうち、所得控除や予定納税に当たるものを名前ごとにまとめる（金額の大きい順）。 */
export function personalPayments(db: DataDb, fiscalYearId: number): PersonalPayment[] {
  const ownerDraw = findAccountIdByName(db, '事業主貸')
  if (ownerDraw == null) return []
  const lines = db
    .select({
      date: journalEntries.entryDate,
      description: journalEntries.description,
      sub: subAccounts.name,
      side: journalLines.side,
      amount: journalLines.amount,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
    .leftJoin(subAccounts, eq(journalLines.subAccountId, subAccounts.id))
    .where(
      and(
        eq(journalEntries.fiscalYearId, fiscalYearId),
        eq(journalEntries.status, 'confirmed'),
        eq(journalLines.accountId, ownerDraw),
      ),
    )
    .all()

  const found = new Map<string, PersonalPayment>()
  for (const { date, description, sub, side, amount } of lines) {
    // 源泉徴収された所得税は、源泉徴収税額として別に集計している。
    if (sub === '源泉所得税') continue
    const kind = personalPaymentOf(`${sub ?? ''} ${description ?? ''}`, date)
    if (!kind) continue
    const row = found.get(kind.name) ?? { ...kind, count: 0, amount: yen(0) }
    row.count += side === 'debit' ? 1 : -1
    row.amount = yen(row.amount + (side === 'debit' ? amount : -amount))
    found.set(kind.name, row)
  }
  return [...found.values()].filter((p) => p.amount > 0).sort((a, b) => b.amount - a.amount)
}
