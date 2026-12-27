import { and, desc, eq, isNotNull, ne } from 'drizzle-orm'
import type { DocumentLineSuggestion } from '@kanean/shared'
import type { DataDb } from '../db/router.js'
import { documentLines, documents } from '../db/data/schema.js'
import { listItems } from '../masters/items.js'

const LIMIT = 200

/**
 * 明細の内容の候補。その取引先に書いた明細、品目マスタ、ほかの書類の明細の順に並べ、
 * 同じ内容は先に出たものだけにする（新しい単価が勝つ）。
 */
export function suggestLines(db: DataDb, counterpartyId: number | null): DocumentLineSuggestion[] {
  const written = db
    .select({
      counterpartyId: documents.counterpartyId,
      itemId: documentLines.itemId,
      description: documentLines.description,
      unitPrice: documentLines.unitPrice,
      unit: documentLines.unit,
      taxRate: documentLines.taxRate,
      withholding: documentLines.withholding,
    })
    .from(documentLines)
    .innerJoin(documents, eq(documentLines.documentId, documents.id))
    .where(and(ne(documents.status, 'void'), isNotNull(documentLines.description)))
    .orderBy(desc(documents.issueDate), desc(documents.id), documentLines.lineNo)
    .limit(1000)
    .all()
  const items = listItems(db).map((i) => ({
    counterpartyId: null,
    itemId: i.id,
    description: i.name,
    unitPrice: i.unitPrice,
    unit: i.unit,
    taxRate: i.taxRate,
    withholding: i.withholding,
  }))
  const theirs = written.filter(
    (l) => counterpartyId !== null && l.counterpartyId === counterpartyId,
  )
  const others = written.filter(
    (l) => counterpartyId === null || l.counterpartyId !== counterpartyId,
  )
  const byName = new Map<string, DocumentLineSuggestion>()
  for (const { counterpartyId: _, description, ...line } of [...theirs, ...items, ...others]) {
    if (description && !byName.has(description)) byName.set(description, { ...line, description })
  }
  return [...byName.values()].slice(0, LIMIT)
}
