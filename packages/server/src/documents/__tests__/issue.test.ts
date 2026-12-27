import { eq } from 'drizzle-orm'
import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { getAttachmentRow, readAttachmentBytes } from '../../attachments/service.js'
import { journalEntries } from '../../db/data/schema.js'
import { createCounterparty } from '../../masters/counterparties.js'
import { renderDocument } from '../../pdf/documentPaper.js'
import { createDocument, getDocument, updateDocument } from '../documents.js'
import { cancelPayment, collectPayment } from '../invoicing.js'
import { issueDocument, reopenDocument } from '../issue.js'
import { BOOK, invoice, line, openBook, useTempData } from './book.js'

useTempData()

describe('書類の発行', () => {
  it('請求書は売上を計上し、発行したときの紙面を控えに残す', async () => {
    const { db } = openBook()
    const input = invoice({ counterpartyId: createCounterparty(db, { name: '株式会社ソラノワ' }) })
    const id = createDocument(db, input)
    await issueDocument(db, BOOK, id)
    const doc = getDocument(db, id)
    expect(doc).toMatchObject({
      status: 'issued',
      copies: [
        {
          fileName: '20260331_株式会社ソラノワ_請求書_2026-001.pdf',
          contentType: 'application/pdf',
        },
      ],
    })
    expect(doc.journalEntryId).not.toBeNull()
    const copy = readAttachmentBytes(BOOK, getAttachmentRow(db, doc.copies[0].id)!)
    expect(copy.equals(Buffer.from(await renderDocument(db, BOOK, input)))).toBe(true)
  })

  it('見積書は発行済みにするだけで、仕訳は作らない', async () => {
    const { db } = openBook()
    const id = createDocument(
      db,
      invoice({ docType: 'quote', counterpartyId: createCounterparty(db, { name: 'ソラノワ' }) }),
    )
    await issueDocument(db, BOOK, id)
    expect(getDocument(db, id)).toMatchObject({
      status: 'issued',
      journalEntryId: null,
      copies: [{}],
    })
    expect(db.select().from(journalEntries).all()).toEqual([])
  })

  it('足りないところがあれば発行せず、下書きのまま', async () => {
    const { db } = openBook()
    const id = createDocument(db, invoice())
    await expect(issueDocument(db, BOOK, id)).rejects.toThrow('宛先を選んでください')
    expect(getDocument(db, id)).toMatchObject({ status: 'draft', copies: [] })
  })

  it('下書きに戻すと売上の仕訳が消える。直して発行し直すと、前の控えも残る', async () => {
    const { db } = openBook()
    const input = invoice({ counterpartyId: createCounterparty(db, { name: 'ソラノワ' }) })
    const id = createDocument(db, input)
    await issueDocument(db, BOOK, id)
    reopenDocument(db, id)
    expect(getDocument(db, id)).toMatchObject({ status: 'draft', journalEntryId: null })
    expect(db.select().from(journalEntries).all()).toEqual([])
    updateDocument(db, id, { ...input, lines: [line(120_000)] })
    await issueDocument(db, BOOK, id)
    expect(getDocument(db, id).copies).toHaveLength(2)
  })

  it('入金まで済んだ請求書は、入金を取り消してから下書きに戻す', async () => {
    const { db } = openBook()
    const id = createDocument(
      db,
      invoice({ counterpartyId: createCounterparty(db, { name: 'ソラノワ' }) }),
    )
    await issueDocument(db, BOOK, id)
    collectPayment(db, { documentId: id, paymentDate: '2026-04-30' })
    expect(() => reopenDocument(db, id)).toThrow(/先に入金を取り消して/)
    cancelPayment(db, id)
    reopenDocument(db, id)
    expect(
      db.select().from(journalEntries).where(eq(journalEntries.source, 'invoice')).all(),
    ).toEqual([])
  })
})

describe('書類の紙面', () => {
  it('同じ内容なら同じ PDF になる', async () => {
    const { db } = openBook()
    const [a, b] = [
      await renderDocument(db, BOOK, invoice()),
      await renderDocument(db, BOOK, invoice()),
    ]
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true)
  })

  it('明細が多ければページを増やす。書きかけでも描ける', async () => {
    const { db } = openBook()
    const pages = async (n: number) =>
      (
        await PDFDocument.load(
          await renderDocument(
            db,
            BOOK,
            invoice({ lines: Array.from({ length: n }, () => line(1000)) }),
          ),
        )
      ).getPageCount()
    expect([await pages(1), await pages(40), await pages(80)]).toEqual([1, 2, 4])
    await expect(
      renderDocument(db, BOOK, { docType: 'invoice', lines: [] }),
    ).resolves.toBeInstanceOf(Uint8Array)
  })
})
