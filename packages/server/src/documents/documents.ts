import { isYen } from '@kanean/shared'
import { and, asc, desc, eq, inArray, ne, or, sql, type SQL } from 'drizzle-orm'
import { containsText, everyWord } from '../db/like.js'
import {
  DOCUMENT_LABELS,
  documentLineAmount,
  isDate,
  isDocumentQuantity,
  yen,
  type DocumentDetail,
  type DocumentInput,
  type DocumentLineInput,
  type DocumentLineView,
  type DocumentReceipt,
  type DocumentStatus,
  type DocumentType,
  type DocumentView,
  type DocumentTaxRate,
} from '@kanean/shared'
import { documentTotals, type DocumentAmountLine } from '@kanean/core'
import { listAttachmentsFor } from '../attachments/service.js'
import { trimToNull as t } from '../db/crudHelpers.js'
import type { DataDb, DataTx } from '../db/router.js'
import { findWithheldAccount } from '../journal/withheldAccount.js'
import {
  counterparties,
  documentLines,
  documents,
  journalEntries,
  journalLines,
  rawTransactions,
} from '../db/data/schema.js'

/**
 * 書類（見積書・納品書・請求書・領収書）の下書きと一覧（F-INV・data-model §2.13）。
 *
 * 合計は明細からサーバが計算し、送られてきた合計は使わない。下書きは書きかけのまま保存でき、
 * 足りないところは発行するときに確かめる（check.ts）。発行は issue.ts、売掛金と入金の仕訳は invoicing.ts。
 * ⚠️ legalRisk:medium/high — 売上計上時期・源泉・消費税区分は税理士サインオフ対象。
 */

type DocumentRow = typeof documents.$inferSelect

const RATES: readonly number[] = [10, 8, 1, 0]

function assertDate(value: string | null, label: string): void {
  if (value !== null && !isDate(value)) throw new Error(`${label}の日付が正しくありません`)
}

/** 明細の金額。数量と単価があれば、そこから計算する。 */
function amountOf(l: DocumentLineInput): number {
  return l.quantity != null && l.unitPrice != null
    ? documentLineAmount(l.unitPrice, l.quantity)
    : (l.amount ?? 0)
}

function assertLine(l: DocumentLineInput, n: number): void {
  if (l.unitPrice != null && !isYen(l.unitPrice))
    throw new Error(`明細${n}: 単価は円単位で指定してください`)
  if (l.quantity != null && !isDocumentQuantity(l.quantity))
    throw new Error(`明細${n}: 数量は小数第3位までで指定してください`)
  if (l.amount != null && !isYen(l.amount))
    throw new Error(`明細${n}: 金額は円単位で指定してください`)
  if (l.taxRate != null && !RATES.includes(l.taxRate))
    throw new Error(
      `明細${n}: 税率は 10 / 8 / 1 / 0（輸出免税）で指定してください。対象外は null です`,
    )
}

/** 明細を、金額の計算に使う形にする。 */
export const amountLines = (lines: readonly DocumentLineInput[]): DocumentAmountLine[] =>
  lines.map((l) => ({
    amount: amountOf(l),
    taxRate: (l.taxRate ?? null) as DocumentTaxRate,
    withholding: l.withholding ?? false,
  }))

function headerOf(input: DocumentInput) {
  if (!Object.hasOwn(DOCUMENT_LABELS, input.docType))
    throw new Error(
      `docType は ${Object.keys(DOCUMENT_LABELS).join('/')} のいずれかで指定してください`,
    )
  input.lines.forEach((l, i) => assertLine(l, i + 1))
  const header = {
    docType: input.docType,
    docNo: t(input.docNo),
    counterpartyId: input.counterpartyId ?? null,
    honorific: t(input.honorific),
    subject: t(input.subject),
    issueDate: t(input.issueDate),
    dueDate: t(input.dueDate),
    revenueRecognitionDate: t(input.revenueRecognitionDate),
    paymentInfo: t(input.paymentInfo),
    remarks: t(input.remarks),
    memo: t(input.memo),
  }
  assertDate(header.issueDate, DOCUMENT_LABELS[input.docType])
  assertDate(header.dueDate, input.docType === 'quote' ? '有効期限' : '支払期限')
  assertDate(header.revenueRecognitionDate, '取引日')
  const { subtotal, taxTotal, withholdingTotal, total } = documentTotals(amountLines(input.lines))
  return { ...header, subtotal, taxTotal, withholdingTotal, total }
}

function insertLines(tx: DataTx, documentId: number, lines: readonly DocumentLineInput[]): void {
  if (lines.length === 0) return
  tx.insert(documentLines)
    .values(
      lines.map((l, i) => ({
        documentId,
        lineNo: i + 1,
        itemId: l.itemId ?? null,
        description: t(l.description),
        deliveryDate: t(l.deliveryDate),
        unitPrice: l.unitPrice ?? null,
        quantity: l.quantity ?? null,
        unit: t(l.unit),
        amount: amountOf(l),
        taxRate: l.taxRate ?? null,
        withholding: l.withholding ?? false,
        deliveryDocNo: t(l.deliveryDocNo),
      })),
    )
    .run()
}

function requireRow(db: DataDb | DataTx, id: number): DocumentRow {
  const row = db.select().from(documents).where(eq(documents.id, id)).get()
  if (!row) throw new Error(`書類 ${id} が見つかりません`)
  return row
}

const viewQuery = (db: DataDb) =>
  db
    .select({
      doc: documents,
      counterpartyName: counterparties.name,
      paymentDate: journalEntries.entryDate,
    })
    .from(documents)
    .leftJoin(counterparties, eq(documents.counterpartyId, counterparties.id))
    .leftJoin(journalEntries, eq(documents.paymentEntryId, journalEntries.id))

const toView = ({
  doc,
  counterpartyName,
  paymentDate,
}: {
  doc: DocumentRow
  counterpartyName: string | null
  paymentDate: string | null
}): DocumentView => ({
  ...doc,
  docType: doc.docType as DocumentType,
  status: doc.status as DocumentStatus,
  counterpartyName,
  paymentDate,
})

/** 入金の仕訳（最初の借方が入金、ほかの借方は差し引かれた源泉徴収と手数料）から、入った額を読む。 */
function receiptOf(db: DataDb, entryId: number | null): DocumentReceipt | null {
  if (entryId === null) return null
  const [deposit, ...cuts] = db
    .select({ amount: journalLines.amount, subAccountId: journalLines.subAccountId })
    .from(journalLines)
    .where(and(eq(journalLines.entryId, entryId), eq(journalLines.side, 'debit')))
    .orderBy(asc(journalLines.lineNo))
    .all()
  const withheld = findWithheldAccount(db)?.subAccountId
  const sum = (lines: typeof cuts) => yen(lines.reduce((total, l) => total + l.amount, 0))
  return {
    amount: yen(deposit?.amount ?? 0),
    withholding: sum(cuts.filter((l) => l.subAccountId !== null && l.subAccountId === withheld)),
    fee: sum(cuts.filter((l) => l.subAccountId === null || l.subAccountId !== withheld)),
    invoices: db
      .select({ id: documents.id })
      .from(documents)
      .where(eq(documents.paymentEntryId, entryId))
      .all().length,
    from: paymentOrigin(db, entryId),
  }
}

/** 入金の仕訳の出どころ。 */
export function paymentOrigin(db: DataDb, entryId: number): DocumentReceipt['from'] {
  const row = db
    .select({ source: journalEntries.source, rawId: rawTransactions.id })
    .from(journalEntries)
    .leftJoin(rawTransactions, eq(rawTransactions.journalEntryId, journalEntries.id))
    .where(eq(journalEntries.id, entryId))
    .get()
  return row?.source === 'invoice' ? 'here' : row?.rawId != null ? 'imported' : 'entry'
}

/** 書類1件（明細・金額・入金・つながる書類・発行した控え）。 */
export function getDocument(db: DataDb, id: number): DocumentDetail {
  requireRow(db, id)
  const view = toView(viewQuery(db).where(eq(documents.id, id)).get()!)
  const lines: DocumentLineView[] = db
    .select()
    .from(documentLines)
    .where(eq(documentLines.documentId, id))
    .orderBy(asc(documentLines.lineNo))
    .all()
  const linked = db
    .select({
      id: documents.id,
      docType: documents.docType,
      docNo: documents.docNo,
      status: documents.status,
    })
    .from(documents)
    .where(
      and(
        ne(documents.status, 'void'),
        or(eq(documents.convertedFromId, id), eq(documents.id, view.convertedFromId ?? -1)),
      ),
    )
    .orderBy(asc(documents.id))
    .all()
  return {
    ...view,
    lines,
    totals: documentTotals(amountLines(lines)),
    received: receiptOf(db, view.paymentEntryId),
    linked: linked.map((d) => ({
      ...d,
      docType: d.docType as DocumentType,
      status: d.status as DocumentStatus,
    })),
    copies: listAttachmentsFor(db, { type: 'document', id }),
  }
}

export interface ListDocumentsFilter {
  docType?: string
  status?: string
  counterpartyId?: number
  /** 番号・件名・取引先の部分一致。数字なら合計の額も見る。 */
  q?: string
  limit?: number
}

/** 請求額（源泉徴収税額を引いた額）で探す条件。一覧にも紙面にも、この額を出している。 */
const billedIs = (amount: number): SQL | undefined =>
  and(
    inArray(documents.docType, ['invoice', 'receipt']),
    sql`${documents.total} - coalesce(${documents.withholdingTotal}, 0) = ${amount}`,
  )

/** 書類の一覧（新しい順）。削除したものは、status で指定したときだけ返す。 */
export function listDocuments(db: DataDb, filter: ListDocumentsFilter = {}): DocumentView[] {
  const { q } = filter
  return viewQuery(db)
    .where(
      and(
        filter.docType ? eq(documents.docType, filter.docType) : undefined,
        filter.status ? eq(documents.status, filter.status) : ne(documents.status, 'void'),
        filter.counterpartyId != null
          ? eq(documents.counterpartyId, filter.counterpartyId)
          : undefined,
        q
          ? everyWord(q, (word, amount) =>
              or(
                containsText(documents.docNo, word),
                containsText(documents.subject, word),
                containsText(counterparties.name, word),
                amount === null ? undefined : or(eq(documents.total, amount), billedIs(amount)),
              ),
            )
          : undefined,
      ),
    )
    .orderBy(desc(documents.issueDate), desc(documents.id))
    .limit(filter.limit ?? -1)
    .all()
    .map(toView)
}

/** 下書きを作る。 */
export function createDocument(db: DataDb, input: DocumentInput): number {
  const header = headerOf(input)
  const now = new Date().toISOString()
  return db.transaction((tx) => {
    if (input.convertedFromId != null) requireRow(tx, input.convertedFromId)
    const doc = tx
      .insert(documents)
      .values({
        ...header,
        convertedFromId: input.convertedFromId ?? null,
        status: 'draft',
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get()
    insertLines(tx, doc.id, input.lines)
    return doc.id
  })
}

/** 下書きを直す（明細は丸ごと入れ替える）。もとにした書類は変えない。 */
export function updateDocument(db: DataDb, id: number, input: DocumentInput): void {
  if (requireRow(db, id).status !== 'draft')
    throw new Error('発行済みの書類は直せません（先に下書きに戻してください）')
  const header = headerOf(input)
  db.transaction((tx) => {
    tx.update(documents)
      .set({ ...header, updatedAt: new Date().toISOString() })
      .where(eq(documents.id, id))
      .run()
    tx.delete(documentLines).where(eq(documentLines.documentId, id)).run()
    insertLines(tx, id, input.lines)
  })
}

export function setDocumentStatus(
  db: DataDb | DataTx,
  ids: readonly number[],
  status: DocumentStatus,
): void {
  db.update(documents)
    .set({ status, updatedAt: new Date().toISOString() })
    .where(inArray(documents.id, [...ids]))
    .run()
}

/** 下書きを削除する（論理削除。{@link restoreDocument} で戻せる）。 */
export function voidDocument(db: DataDb, id: number): void {
  if (requireRow(db, id).status !== 'draft')
    throw new Error('発行済みの書類は削除できません（先に下書きに戻してください）')
  setDocumentStatus(db, [id], 'void')
}

export function restoreDocument(db: DataDb, id: number): void {
  if (requireRow(db, id).status !== 'void') throw new Error('削除した書類ではありません')
  setDocumentStatus(db, [id], 'draft')
}
