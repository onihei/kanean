import {
  DOCUMENT_LABELS,
  isDate,
  type DocumentInput,
  type DocumentLineSuggestion,
  type DocumentPayment,
  type DocumentType,
  type DocumentView,
  type DueInvoice,
  type OpenedDocument,
  type PaymentDefaults,
} from '@kanean/shared'
import { Hono, type Context } from 'hono'
import type { DbRouter } from '../../db/router.js'
import type { BookVariables } from '../../books/middleware.js'
import { getAttachmentRow, readAttachmentBytes } from '../../attachments/service.js'
import { checkDocument } from '../../documents/check.js'
import {
  createDocument,
  getDocument,
  listDocuments,
  restoreDocument,
  updateDocument,
  voidDocument,
} from '../../documents/documents.js'
import {
  cancelPayment,
  collectPayment,
  linkPayment,
  paymentDefaults,
} from '../../documents/invoicing.js'
import { issueDocument, reopenDocument } from '../../documents/issue.js'
import { suggestLines } from '../../documents/lineSuggestions.js'
import { docNoOn } from '../../documents/numbering.js'
import { prefillDocument } from '../../documents/prefill.js'
import { continueInvoices, dueInvoices } from '../../documents/recurring.js'
import { documentFileName, renderDocument } from '../../pdf/documentPaper.js'
import { bookHelpers, intParam, pdfResponse } from '../helpers.js'

type C = Context<{ Variables: BookVariables }>

/** 書類（見積書・納品書・請求書・領収書。F-INV）。 */
export function documentsRoutes(router: DbRouter): Hono<{ Variables: BookVariables }> {
  const app = new Hono<{ Variables: BookVariables }>()
  const { dbOf } = bookHelpers(router)

  const invalid = (c: C, error: string) => c.json({ error }, 400)
  const idQuery = (c: C, name: string): number | null => Number(c.req.query(name)) || null
  const readBody = async <T>(c: C): Promise<T | null> =>
    (await c.req.json().catch(() => null)) as T | null
  const readInput = async (c: C) => {
    const body = await readBody<DocumentInput & { id?: number }>(c)
    return body?.docType && Array.isArray(body.lines) ? body : null
  }
  /** 書類1件への操作。 */
  const action = (path: string, run: (c: C, id: number) => unknown): void => {
    app.post(`/documents/:id/${path}`, async (c) => {
      const id = intParam(c)
      if (id == null) return invalid(c, 'id が不正')
      const result = await run(c, id)
      return result instanceof Response ? result : c.json({ ok: true })
    })
  }

  app.get('/documents', (c) => {
    const counterpartyId = idQuery(c, 'counterpartyId') ?? undefined
    const filter = {
      docType: c.req.query('docType') || undefined,
      status: c.req.query('status') || undefined,
      counterpartyId,
      q: c.req.query('q')?.trim() || undefined,
      limit: idQuery(c, 'limit') ?? undefined,
    }
    return c.json({ documents: listDocuments(dbOf(c), filter) } satisfies {
      documents: DocumentView[]
    })
  })
  // 新しい書類の下書き（番号・日付・振込先を埋め、もとの書類か前回の書類を写したもの）。保存はしない。
  app.get('/documents/prefill', (c) => {
    const docType = c.req.query('docType') ?? ''
    if (!Object.hasOwn(DOCUMENT_LABELS, docType)) return invalid(c, 'docType が不正')
    const from = { fromId: idQuery(c, 'fromId'), counterpartyId: idQuery(c, 'counterpartyId') }
    return c.json(prefillDocument(dbOf(c), docType as DocumentType, from))
  })
  // 日付を変えたときの番号。
  app.get('/documents/number', (c) => {
    const { docType = '', docNo = '', date = '' } = c.req.query()
    if (!Object.hasOwn(DOCUMENT_LABELS, docType) || !docNo || !isDate(date))
      return invalid(c, 'docType・docNo・date が必要')
    return c.json({ docNo: docNoOn(dbOf(c), docType as DocumentType, docNo, date) })
  })
  // いつもの相手への、まだ作っていない次の請求書。POST で、選んだものの下書きを作る。
  app.get('/documents/due', (c) =>
    c.json({ invoices: dueInvoices(dbOf(c)) } satisfies { invoices: DueInvoice[] }),
  )
  app.post('/documents/due', async (c) => {
    const ids = (await readBody<{ fromIds?: unknown }>(c))?.fromIds
    return Array.isArray(ids) && ids.every(Number.isInteger)
      ? c.json({ ids: continueInvoices(dbOf(c), ids) })
      : invalid(c, 'fromIds が必要')
  })
  app.get('/documents/line-suggestions', (c) =>
    c.json({ lines: suggestLines(dbOf(c), idQuery(c, 'counterpartyId')) } satisfies {
      lines: DocumentLineSuggestion[]
    }),
  )
  app.post('/documents/check', async (c) => {
    const input = await readInput(c)
    return input
      ? c.json(checkDocument(dbOf(c), input, input.id))
      : invalid(c, 'docType と lines が必要')
  })
  // 保存していない内容の紙面。
  app.post('/documents/preview', async (c) => {
    const input = await readInput(c)
    return input
      ? pdfResponse(c, 'preview.pdf', await renderDocument(dbOf(c), c.get('bookId'), input))
      : invalid(c, 'docType と lines が必要')
  })
  app.get('/documents/:id', (c) => {
    const id = intParam(c)
    if (id == null) return invalid(c, 'id が不正')
    const db = dbOf(c)
    try {
      const document = getDocument(db, id)
      return c.json({
        document,
        check: document.status === 'draft' ? checkDocument(db, document, id) : null,
      } satisfies OpenedDocument)
    } catch (err) {
      return c.json({ error: (err as Error).message }, 404)
    }
  })
  // 発行済みなら、発行したときの控えを返す。
  app.get('/documents/:id/paper.pdf', async (c) => {
    const id = intParam(c)
    if (id == null) return invalid(c, 'id が不正')
    const db = dbOf(c)
    const doc = getDocument(db, id)
    const copy = doc.status === 'draft' ? undefined : doc.copies.at(-1)
    const row = copy && getAttachmentRow(db, copy.id)
    const bytes = row
      ? readAttachmentBytes(c.get('bookId'), row)
      : await renderDocument(db, c.get('bookId'), doc)
    return pdfResponse(c, copy?.fileName ?? documentFileName(doc, doc.counterpartyName), bytes)
  })
  app.post('/documents', async (c) => {
    const input = await readInput(c)
    return input
      ? c.json({ id: createDocument(dbOf(c), input) })
      : invalid(c, 'docType と lines が必要')
  })
  app.put('/documents/:id', async (c) => {
    const id = intParam(c)
    if (id == null) return invalid(c, 'id が不正')
    const input = await readInput(c)
    if (!input) return invalid(c, 'docType と lines が必要')
    updateDocument(dbOf(c), id, input)
    return c.json({ ok: true })
  })
  action('issue', (c, id) => issueDocument(dbOf(c), c.get('bookId'), id))
  action('reopen', (c, id) => reopenDocument(dbOf(c), id))
  // entryId があれば、もう仕訳に入っている入金と結び付ける。
  action('collect', async (c, id) => {
    const body = await readBody<Partial<DocumentPayment> & { entryId?: number }>(c)
    if (Number.isInteger(body?.entryId))
      return c.json({ result: linkPayment(dbOf(c), id, body!.entryId!) })
    if (!body?.paymentDate) return invalid(c, 'paymentDate が必要')
    return c.json({
      result: collectPayment(dbOf(c), { ...body, paymentDate: body.paymentDate, documentId: id }),
    })
  })
  app.get('/documents/:id/payment', (c) => {
    const id = intParam(c)
    return id == null
      ? invalid(c, 'id が不正')
      : c.json({ payment: paymentDefaults(dbOf(c), id) } satisfies { payment: PaymentDefaults })
  })
  action('uncollect', async (c, id) =>
    cancelPayment(dbOf(c), id, (await readBody<{ keepEntry?: boolean }>(c))?.keepEntry === true),
  )
  action('void', (c, id) => voidDocument(dbOf(c), id))
  action('restore', (c, id) => restoreDocument(dbOf(c), id))

  return app
}
