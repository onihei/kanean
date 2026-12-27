import { and, desc, eq, isNotNull, sql } from 'drizzle-orm'
import {
  yen,
  type AttachmentMeta,
  type FiledDifference,
  type FilingMethod,
  type FilingRecord,
  type FilingTaxKind,
  type Yen,
} from '@kanean/shared'
import {
  addAttachmentTo,
  listAttachmentsFor,
  removeAttachment,
  type AttachmentFileInput,
} from '../attachments/service.js'
import type { DataDb } from '../db/router.js'
import { attachments, filingRecords, fiscalYears } from '../db/data/schema.js'
import { requireFiscalYear } from '../db/lookups.js'
import { buildConsumptionTaxReturn } from '../taxreturn/consumptionTax.js'
import { buildIncomeTaxReturn } from '../taxreturn/incomeTax.js'

/** 提出の事実の記録（税目・提出日・受付番号・控え）。提出が有効かどうかは判定しない。 */

type FilingRecordRow = typeof filingRecords.$inferSelect

function toRecord(db: DataDb, row: FilingRecordRow): FilingRecord {
  return {
    id: row.id,
    fiscalYearId: row.fiscalYearId,
    taxKind: row.taxKind as FilingTaxKind,
    method: row.method as FilingMethod,
    submittedOn: row.submittedOn,
    receiptNumber: row.receiptNumber,
    memo: row.memo,
    amount: row.amount === null ? null : yen(row.amount),
    createdAt: row.createdAt,
    attachments: listAttachmentsFor(db, { type: 'filing_record', id: row.id }),
  }
}

/** いまの帳簿で計算した税額（戻るときは負）。計算できない設定（免税・一般課税）なら null。 */
export function currentTax(db: DataDb, fiscalYearId: number, tax: FilingTaxKind): Yen | null {
  return tax === 'income_tax'
    ? buildIncomeTaxReturn(db, fiscalYearId).balance
    : (buildConsumptionTaxReturn(db, fiscalYearId).calc?.payable ?? null)
}

/** 最後に提出したときの税額と、いまの帳簿の税額の違い。同じなら（比べられなければ）null。 */
export function filedDifference(
  db: DataDb,
  fiscalYearId: number,
  tax: FilingTaxKind,
): FiledDifference | null {
  const last = db
    .select({ amount: filingRecords.amount })
    .from(filingRecords)
    .where(
      and(
        eq(filingRecords.fiscalYearId, fiscalYearId),
        eq(filingRecords.taxKind, tax),
        isNotNull(filingRecords.amount),
      ),
    )
    .orderBy(desc(filingRecords.submittedOn), desc(filingRecords.id))
    .limit(1)
    .all()[0]
  if (!last) return null
  const now = currentTax(db, fiscalYearId, tax)
  return now === null || now === last.amount ? null : { filed: yen(last.amount!), now }
}

export interface CreateFilingRecordInput {
  taxKind: FilingTaxKind
  method: FilingMethod
  submittedOn: string
  receiptNumber?: string | null
  memo?: string | null
}

export function createFilingRecord(
  db: DataDb,
  fiscalYearId: number,
  input: CreateFilingRecordInput,
): FilingRecord {
  const { startDate, endDate } = requireFiscalYear(db, fiscalYearId)
  if (input.submittedOn <= endDate)
    throw new Error(
      `${startDate.slice(0, 4)}年分の申告書を出せるのは、年が明けてからです。提出した日を確かめてください`,
    )
  const row = db
    .insert(filingRecords)
    .values({
      fiscalYearId,
      taxKind: input.taxKind,
      method: input.method,
      submittedOn: input.submittedOn,
      receiptNumber: input.receiptNumber?.trim() || null,
      memo: input.memo?.trim() || null,
      amount: currentTax(db, fiscalYearId, input.taxKind),
      createdAt: new Date().toISOString(),
    })
    .returning()
    .all()[0]
  return toRecord(db, row)
}

/** 完了記録の一覧（新しい順）。year（暦年）指定で当該年分に絞る。 */
export function listFilingRecords(db: DataDb, year?: number): FilingRecord[] {
  return db
    .select({ record: filingRecords })
    .from(filingRecords)
    .innerJoin(fiscalYears, eq(filingRecords.fiscalYearId, fiscalYears.id))
    .where(year === undefined ? undefined : sql`${fiscalYears.startDate} like ${`${year}-%`}`)
    .orderBy(desc(filingRecords.id))
    .all()
    .map(({ record }) => toRecord(db, record))
}

/** 完了記録を添付ごと削除する（誤登録の訂正用。UI からのみ・MCP には露出しない）。 */
export function deleteFilingRecord(db: DataDb, bookId: string, id: number): void {
  const row = db.select().from(filingRecords).where(eq(filingRecords.id, id)).all()[0]
  if (!row) throw new Error(`完了記録 ${id} が見つかりません`)
  const metas = db
    .select({ id: attachments.id })
    .from(attachments)
    .where(sql`${attachments.targetType} = 'filing_record' and ${attachments.targetId} = ${id}`)
    .all()
  for (const m of metas) removeAttachment(db, bookId, m.id)
  db.delete(filingRecords).where(eq(filingRecords.id, id)).run()
}

/** 完了記録に控え（受信通知・申告書控え PDF 等）を添付する。制約は attachments と同一。 */
export function addFilingAttachment(
  db: DataDb,
  bookId: string,
  recordId: number,
  input: AttachmentFileInput,
): AttachmentMeta {
  const row = db
    .select({ id: filingRecords.id })
    .from(filingRecords)
    .where(eq(filingRecords.id, recordId))
    .all()[0]
  if (!row) throw new Error(`完了記録 ${recordId} が見つかりません`)
  return addAttachmentTo(db, bookId, { type: 'filing_record', id: recordId }, input)
}
