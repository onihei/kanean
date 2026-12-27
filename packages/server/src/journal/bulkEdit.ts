import {
  BULK_EDIT_LIMIT,
  type AccountPick,
  type BulkEditInput,
  type BulkEditResult,
  type EntryLineView,
} from '@kanean/shared'
import { and, eq, inArray } from 'drizzle-orm'
import { auditLogs } from '../db/data/schema.js'
import type { DataDb } from '../db/router.js'
import { snapshot } from './audit.js'
import { getEntry, requireStandalone, updateEntry, type UpdateEntryInput } from './entries.js'
import { lineTaxResolver } from './lineTax.js'

/**
 * 仕訳をまとめて直す。1件ずつ直すのと同じ検証・変更の記録・科目の学習を通す。
 * 直せない仕訳（ほかの画面で作ったもの・締めた年度のもの）は、理由と一緒に返し、残りは直す。
 */
export function bulkEdit(
  db: DataDb,
  { ids, account, tax, counterpartyId, departmentId, note }: BulkEditInput,
): BulkEditResult {
  /** すべての行に付けるもの。 */
  const mark = {
    ...(counterpartyId !== undefined && { counterpartyId }),
    ...(departmentId !== undefined && { departmentId }),
  }
  const marks = Object.entries(mark) as [keyof typeof mark, number | null][]
  if (!account && !tax && marks.length === 0) throw new Error('変える内容を選んでください')
  if (ids.length > BULK_EDIT_LIMIT)
    throw new Error(`まとめて直せるのは、1回に${BULK_EDIT_LIMIT.toLocaleString()}件までです`)
  const taxOf = lineTaxResolver(db)
  return editEach(ids, db, (entryId) => {
    requireStandalone(db, entryId)
    const { entryDate, description, memo, slipNo, lines } = getEntry(db, entryId)
    const hit = (l: EntryLineView) => account !== undefined && isAccount(l, account.from)
    const taxed = (l: EntryLineView) => tax !== undefined && l.taxCategoryId === tax.from
    if (!lines.some((l) => hit(l) || taxed(l) || marks.some(([key, id]) => l[key] !== id)))
      return null
    return {
      entryDate,
      description,
      memo,
      slipNo,
      note,
      lines: lines.map((l) => {
        // 税額は、新しい税区分で計算し直す。
        const line = { ...l, ...mark, ...(taxed(l) && { taxCategoryId: tax!.to, taxAmount: null }) }
        if (!hit(l)) return line
        // 前の科目の既定の税区分だった行は、新しい科目の既定にする。自分で選んだ税区分は変えない。
        const usual =
          taxOf({ ...account!.from, amount: l.amount, date: entryDate }).taxCategoryId ===
          l.taxCategoryId
        return { ...line, ...account!.to, ...(usual && { taxCategoryId: null, taxAmount: null }) }
      }),
    }
  })
}

/** まとめて直した仕訳を、直す前の内容に戻す。そのあとでまた変わった仕訳は、変えずに返す。 */
export function revertBulkEdit(db: DataDb, logIds: number[]): BulkEditResult {
  const logs = db
    .select()
    .from(auditLogs)
    .where(and(inArray(auditLogs.id, logIds), eq(auditLogs.action, 'update')))
    .all()
  const byEntry = new Map(logs.map((l) => [l.targetId, l]))
  return editEach([...byEntry.keys()], db, (entryId) => {
    const { before, after } = byEntry.get(entryId)!
    if (snapshot(db, entryId) !== after) throw new Error('直したあとに、また変わっています')
    const { entry, lines } = JSON.parse(before!) as {
      entry: UpdateEntryInput
      lines: UpdateEntryInput['lines']
    }
    return { ...entry, lines, note: '直す前の内容に戻した' }
  })
}

const isAccount = (line: AccountPick, { accountId, subAccountId }: AccountPick): boolean =>
  line.accountId === accountId && line.subAccountId === subAccountId

/** 1件ずつ直す。change が null を返した仕訳は、変えるところが無い。 */
function editEach(
  ids: readonly number[],
  db: DataDb,
  change: (entryId: number) => UpdateEntryInput | null,
): BulkEditResult {
  const result: BulkEditResult = { logIds: [], skipped: [] }
  db.transaction(() => {
    for (const entryId of new Set(ids)) {
      try {
        const next = change(entryId)
        if (next) result.logIds.push(updateEntry(db, entryId, next))
      } catch (e) {
        result.skipped.push({ entryId, reason: (e as Error).message })
      }
    }
  })
  return result
}
