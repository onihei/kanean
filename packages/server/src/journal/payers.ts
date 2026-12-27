import { and, asc, desc, eq, inArray, isNotNull, or } from 'drizzle-orm'
import {
  counterparties,
  importBatches,
  journalEntries,
  journalLines,
  rawTransactions,
  subAccounts,
} from '../db/data/schema.js'
import type { DataDb } from '../db/router.js'
import { nameFinder } from './bankText.js'

export interface Payer {
  id: number
  name: string
}

/**
 * 入金の名義から分かる取引先（下書きの id ごと）。
 * 同じ摘要の入金を前に確定していれば、そのときの相手とみる。フリガナの無い取引先や略称の名義も、1度確定すれば次から分かる。
 * はじめての摘要なら、名前が摘要に現れる取引先が1件だけのとき、その相手とみる。
 */
export function payersOf(
  db: DataDb,
  deposits: readonly { id: number; rawId: number | null; description: string | null }[],
): Map<number, Payer> {
  const found = new Map<number, Payer>()
  if (deposits.length === 0) return found
  const partners = db
    .select({ id: counterparties.id, name: counterparties.name, nameKana: counterparties.nameKana })
    .from(counterparties)
    .where(eq(counterparties.isActive, true))
    .orderBy(asc(counterparties.id))
    .all()
  const byId = new Map(partners.map((p) => [p.id, p]))
  const mentioned = nameFinder(partners, (p) => [p.name, p.nameKana])
  const before = settledBefore(db, [...new Set(deposits.flatMap((d) => d.description ?? []))])
  const sources = sourceTypesOf(
    db,
    deposits.flatMap((d) => d.rawId ?? []),
  )
  for (const { id, rawId, description } of deposits) {
    if (!description) continue
    const last = rawId !== null && before.get(`${sources.get(rawId)}:${description}`)
    const named = mentioned(description)
    const payer = (last && byId.get(last)) || (named.length === 1 ? named[0] : undefined)
    if (payer) found.set(id, { id: payer.id, name: payer.name })
  }
  return found
}

/** 摘要ごとの、いちばん新しく確定した入金の相手（`取込元:摘要` ごと）。 */
function settledBefore(db: DataDb, descriptions: readonly string[]): Map<string, number> {
  const last = new Map<string, number>()
  for (let i = 0; i < descriptions.length; i += 500) {
    const rows = db
      .select({
        sourceType: importBatches.sourceType,
        description: rawTransactions.description,
        onLine: journalLines.counterpartyId,
        onSub: subAccounts.counterpartyId,
      })
      .from(rawTransactions)
      .innerJoin(importBatches, eq(rawTransactions.batchId, importBatches.id))
      .innerJoin(journalEntries, eq(rawTransactions.journalEntryId, journalEntries.id))
      .innerJoin(journalLines, eq(journalLines.entryId, journalEntries.id))
      .leftJoin(subAccounts, eq(journalLines.subAccountId, subAccounts.id))
      .where(
        and(
          inArray(rawTransactions.description, descriptions.slice(i, i + 500)),
          eq(rawTransactions.direction, 'in'),
          eq(journalEntries.status, 'confirmed'),
          or(isNotNull(journalLines.counterpartyId), isNotNull(subAccounts.counterpartyId)),
        ),
      )
      .orderBy(desc(journalEntries.entryDate), desc(journalEntries.id), asc(journalLines.lineNo))
      .all()
    for (const r of rows) {
      const key = `${r.sourceType}:${r.description}`
      if (!last.has(key)) last.set(key, (r.onLine ?? r.onSub)!)
    }
  }
  return last
}

/** 明細ごとの取込元（bank_ufj など）。 */
export function sourceTypesOf(db: DataDb, rawIds: readonly number[]): Map<number, string> {
  const map = new Map<number, string>()
  for (let i = 0; i < rawIds.length; i += 500) {
    const rows = db
      .select({ id: rawTransactions.id, sourceType: importBatches.sourceType })
      .from(rawTransactions)
      .innerJoin(importBatches, eq(rawTransactions.batchId, importBatches.id))
      .where(inArray(rawTransactions.id, rawIds.slice(i, i + 500)))
      .all()
    for (const r of rows) map.set(r.id, r.sourceType)
  }
  return map
}
