import { addAttachmentTo } from '../attachments/service.js'
import type { DataDb } from '../db/router.js'
import { deleteEntry } from '../journal/entries.js'
import { documentFileName, renderDocument } from '../pdf/documentPaper.js'
import { checkDocument } from './check.js'
import { getDocument, setDocumentStatus } from './documents.js'
import { issueInvoice } from './invoicing.js'

/**
 * 書類を発行する。請求書は売上を計上し、どの書類も発行したときの紙面を控えとして保存する。
 * 足りない項目があれば発行しない。
 */
export async function issueDocument(db: DataDb, bookId: string, id: number): Promise<void> {
  const doc = getDocument(db, id)
  if (doc.status !== 'draft') throw new Error('下書きの書類だけを発行できます')
  const { problems } = checkDocument(db, doc, id)
  if (problems.length > 0) throw new Error(problems[0].text)
  const bytes = Buffer.from(await renderDocument(db, bookId, doc))
  db.transaction(() => {
    if (doc.docType === 'invoice') issueInvoice(db, id)
    else setDocumentStatus(db, [id], 'issued')
    addAttachmentTo(
      db,
      bookId,
      { type: 'document', id },
      {
        fileName: documentFileName(doc, doc.counterpartyName),
        contentType: 'application/pdf',
        bytes,
      },
    )
  })
}

/** 発行を取り消して下書きに戻す。請求書は売上の仕訳を消す。送ったかもしれない控えは残す。 */
export function reopenDocument(db: DataDb, id: number): void {
  const doc = getDocument(db, id)
  if (doc.status === 'collected')
    throw new Error('入金まで済んでいます（先に入金を取り消してください）')
  if (doc.status !== 'issued') throw new Error('発行済みの書類ではありません')
  if (doc.journalEntryId != null && doc.docType === 'invoice')
    deleteEntry(db, doc.journalEntryId, '請求書を下書きに戻した')
  else setDocumentStatus(db, [id], 'draft')
}
