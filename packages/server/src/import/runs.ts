import type { ImportRun } from '@kanean/shared'
import { desc, eq, inArray, min, sql } from 'drizzle-orm'
import { rewindWatermark } from '../acquisition/watermark.js'
import { removeAttachment } from '../attachments/service.js'
import { dataDir } from '../config.js'
import { attachments, importBatches, journalEntries, rawTransactions } from '../db/data/schema.js'
import type { DataDb } from '../db/router.js'
import { deleteEntry } from '../journal/entries.js'
import { journalizeRawById } from '../journal/journalize.js'

/** 口座の取り込みの一覧（新しい順）。1件も入らなかった取り込みは、取り消すものが無いので出さない。 */
export function listImportRuns(db: DataDb, accountRef: string): ImportRun[] {
  return db
    .select({
      id: importBatches.id,
      importedAt: sql<string>`coalesce(${importBatches.importedAt}, '')`,
      fileName: importBatches.fileName,
      count: sql<number>`count(*)`,
      from: sql<string>`min(${rawTransactions.txnDate})`,
      to: sql<string>`max(${rawTransactions.txnDate})`,
      confirmed: sql<number>`sum(case when ${journalEntries.status} = 'confirmed' then 1 else 0 end)`,
    })
    .from(importBatches)
    .innerJoin(rawTransactions, eq(rawTransactions.batchId, importBatches.id))
    .leftJoin(journalEntries, eq(rawTransactions.journalEntryId, journalEntries.id))
    .where(eq(importBatches.accountRef, accountRef))
    .groupBy(importBatches.id)
    .orderBy(desc(importBatches.id))
    .all()
}

/**
 * 1回の取り込みを取り消す。取り込んだ明細と、そこから作った仕訳（確定したものも）と、それに付けた証憑を消す。
 * 口座間の振替にまとめた相手の口座の明細は、振替をやめて確認待ちに戻す。消した仕訳の内容は、履歴に残る。
 * アプリが明細を取りに行く口座では、消した期間を次にもう一度取りに行けるようにする。
 */
export function undoImport(db: DataDb, bookId: string, batchId: number): void {
  const batch = db.select().from(importBatches).where(eq(importBatches.id, batchId)).get()
  const ids = db
    .select({ id: rawTransactions.id })
    .from(rawTransactions)
    .where(eq(rawTransactions.batchId, batchId))
    .all()
    .map((r) => r.id)
  if (!batch?.accountRef || ids.length === 0) throw new Error('その取り込みは、もうありません')
  const own = new Set(ids)
  const from = db
    .select({ date: min(rawTransactions.txnDate) })
    .from(rawTransactions)
    .where(eq(rawTransactions.batchId, batchId))
    .get()!.date!
  const evidence = db.transaction((tx) => {
    const others: number[] = []
    for (const id of ids) {
      // 同じ取り込みの中の振替では、相手の行を消したときに、この行の仕訳も無くなっている。
      const raw = tx.select().from(rawTransactions).where(eq(rawTransactions.id, id)).get()!
      if (raw.journalEntryId === null) continue
      if (raw.settlementRawId !== null && !own.has(raw.settlementRawId))
        others.push(raw.settlementRawId)
      deleteEntry(db, raw.journalEntryId, '明細の取り込みを取り消したため')
    }
    for (const id of others) journalizeRawById(db, id)
    const kept = tx
      .select({ id: attachments.id })
      .from(attachments)
      .where(
        sql`${attachments.targetType} = 'raw_transaction' and ${attachments.targetId} in ${ids}`,
      )
      .all()
    for (let i = 0; i < ids.length; i += 500)
      tx.delete(rawTransactions)
        .where(inArray(rawTransactions.id, ids.slice(i, i + 500)))
        .run()
    tx.delete(importBatches).where(eq(importBatches.id, batchId)).run()
    return kept
  })
  rewindWatermark(dataDir(), bookId, batch.sourceType, from)
  // ファイルは元に戻せないので、帳簿の書き込みが済んでから消す。
  for (const { id } of evidence) removeAttachment(db, bookId, id)
}
