import type { AuditAction, AuditLogPage, AuditLogView } from '@kanean/shared'
import { and, asc, desc, eq, inArray, sql, type SQL } from 'drizzle-orm'
import { auditLogs, journalEntries, journalLines } from '../db/data/schema.js'
import type { DataDb, DataTx } from '../db/router.js'

/** 仕訳の訂正・削除の記録（docs/data-model.md の audit_logs）。追記だけで、消したり直したりしない。 */

/** 仕訳の、いまの内容（JSON 文字列）。 */
export function snapshot(db: DataDb | DataTx, entryId: number): string | null {
  const entry = db.select().from(journalEntries).where(eq(journalEntries.id, entryId)).get()
  if (!entry) return null
  const lines = db
    .select()
    .from(journalLines)
    .where(eq(journalLines.entryId, entryId))
    .orderBy(asc(journalLines.lineNo))
    .all()
  return JSON.stringify({ entry, lines })
}

/** 記録を1つ足し、その id を返す。 */
export function writeAudit(
  db: DataDb | DataTx,
  log: {
    targetId: number
    action: AuditAction
    before: string | null
    after: string | null
    note?: string | null
  },
): number {
  return db
    .insert(auditLogs)
    .values({
      targetType: 'journal_entry',
      ...log,
      note: log.note ?? null,
      at: new Date().toISOString(),
    })
    .returning({ id: auditLogs.id })
    .get().id
}

/** 計算して作った仕訳を、消す前の内容を記録に残して消す。ほかの表からの参照は、先に外しておく。 */
export function removeEntries(tx: DataTx, ids: number[], note: string): void {
  if (ids.length === 0) return
  for (const id of ids)
    writeAudit(tx, { targetId: id, action: 'delete', before: snapshot(tx, id), after: null, note })
  tx.delete(journalLines).where(inArray(journalLines.entryId, ids)).run()
  tx.delete(journalEntries).where(inArray(journalEntries.id, ids)).run()
}

/** 1つの仕訳の記録（新しい順）。 */
export function listAuditLogs(db: DataDb, targetId: number): AuditLogView[] {
  return select(db, eq(auditLogs.targetId, targetId))
}

/** 年度の仕訳の記録（新しい順）。日付を直して年度をまたいだものは、どちらの年度にも出る。 */
export function auditLogPage(
  db: DataDb,
  fiscalYearId: number,
  { offset = 0, limit = 100 }: { offset?: number; limit?: number },
): AuditLogPage {
  const ofYear = sql`${fiscalYearId} in (json_extract(${auditLogs.before}, '$.entry.fiscalYearId'), json_extract(${auditLogs.after}, '$.entry.fiscalYearId'))`
  const { total } = db
    .select({ total: sql<number>`count(*)` })
    .from(auditLogs)
    .where(ofYear)
    .all()[0]
  return { logs: select(db, ofYear, { offset, limit }), total }
}

function select(
  db: DataDb,
  where: SQL,
  { offset = 0, limit = -1 }: { offset?: number; limit?: number } = {},
): AuditLogView[] {
  return db
    .select()
    .from(auditLogs)
    .where(and(eq(auditLogs.targetType, 'journal_entry'), where))
    .orderBy(desc(auditLogs.id))
    .limit(limit)
    .offset(offset)
    .all()
    .map(({ id, targetId, action, note, at, before, after }) => ({
      id,
      targetId,
      action: action as AuditAction,
      note,
      at,
      before: before && JSON.parse(before),
      after: after && JSON.parse(after),
    }))
}
