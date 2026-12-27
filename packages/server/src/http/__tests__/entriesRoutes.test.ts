import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import type { DraftView, EntryDetail } from '@kanean/shared'
import type { BookVariables } from '../../books/middleware.js'
import { fiscalYears, journalLines } from '../../db/data/schema.js'
import { requireAccountIdByName } from '../../db/lookups.js'
import { DbRouter } from '../../db/router.js'
import { BOOK, invoice, linesOf, openBook, useTempData } from '../../documents/__tests__/book.js'
import { createDocument, getDocument } from '../../documents/documents.js'
import { collectPayment, issueInvoice } from '../../documents/invoicing.js'
import { bankImport } from '../../import/bankImport.js'
import { getEntry } from '../../journal/entries.js'
import { createCounterparty } from '../../masters/counterparties.js'
import { registerService } from '../../masters/services.js'
import { createSubAccount } from '../../masters/subAccounts.js'
import { apiErrorHandler } from '../errors.js'
import { entriesRoutes } from '../routes/entries.js'
import { importsRoutes } from '../routes/imports.js'

useTempData()

function setup() {
  const router = new DbRouter()
  const { db, fiscalYearId } = openBook(router)
  const app = new Hono<{ Variables: BookVariables }>()
  app.use('*', async (c, next) => {
    c.set('bookId', BOOK)
    await next()
  })
  app.onError(apiErrorHandler)
  app.route('/', entriesRoutes(router))
  app.route('/', importsRoutes(router))
  const send = async (method: string, path: string, body: unknown = {}) => {
    const res = await app.request(path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: method === 'GET' ? undefined : JSON.stringify(body),
    })
    return {
      status: res.status,
      body: (await res.json()) as { error?: string; entry?: EntryDetail; drafts?: DraftView[] },
    }
  }
  const counterpartyId = createCounterparty(db, { name: '合同会社ルポ', nameKana: 'ルポ' })
  const issued = () => {
    const id = createDocument(db, invoice({ counterpartyId }))
    return { id, sale: issueInvoice(db, id).entryId }
  }
  /** 銀行から取り込んだ入金の下書き。 */
  const deposit = async (amount: number) => {
    registerService(db, { serviceKey: 'bank_ufj' })
    bankImport(router, BOOK, {
      accountRef: 'bank_ufj-1',
      transactions: [
        { txnDate: '2026-04-30', amount, direction: 'in', description: 'フリコミ ド)ルポ' },
      ],
    })
    return (await send('GET', '/drafts')).body.drafts![0]
  }
  return { db, fiscalYearId, send, issued, deposit }
}

describe('請求書とつながった仕訳', () => {
  it('売上の仕訳も入金の仕訳も、仕訳帳からは変えられない。請求書の画面へ案内する', async () => {
    const { db, send, issued } = setup()
    const { id, sale } = issued()
    const { entryId: payment } = collectPayment(db, { documentId: id, paymentDate: '2026-04-30' })
    for (const [entry, reason] of [
      [sale, '請求書 2026-001 の売上の仕訳です。直すときは、請求書の画面で下書きに戻してください'],
      [
        payment,
        '請求書 2026-001 の入金の仕訳です。直すときは、請求書の画面で入金を取り消してください',
      ],
    ] as const) {
      const before = linesOf(db, entry)
      const { entryDate, lines } = (await send('GET', `/entries/${entry}`)).body.entry!
      const tries = [
        send('PUT', `/entries/${entry}`, {
          entryDate,
          lines: lines.map((l) => ({ ...l, amount: 1 })),
        }),
        send('POST', `/entries/${entry}/unconfirm`),
        send('DELETE', `/entries/${entry}`),
      ]
      for (const r of await Promise.all(tries))
        expect(r).toEqual({ status: 400, body: { error: reason } })
      expect(linesOf(db, entry)).toEqual(before)
    }
    expect(getDocument(db, id)).toMatchObject({
      status: 'collected',
      journalEntryId: sale,
      paymentEntryId: payment,
    })
  })

  it('取り込んだ入金を請求書に充てた直後の「元に戻す」は、請求書も入金待ちに戻す', async () => {
    const { db, send, issued, deposit } = setup()
    const { id } = issued()
    const draft = await deposit(110_000)
    const imported = linesOf(db, draft.id)
    expect((await send('POST', `/drafts/${draft.id}/settle`, { documentIds: [id] })).status).toBe(
      200,
    )
    expect((await send('POST', `/entries/${draft.id}/unconfirm`)).status).toBe(400)
    expect(
      (await send('POST', `/entries/${draft.id}/unconfirm`, { asImported: true })).status,
    ).toBe(200)
    expect(getDocument(db, id)).toMatchObject({ status: 'issued', paymentEntryId: null })
    expect(linesOf(db, draft.id)).toEqual(imported)
  })
})

it('決算整理などの処理が作った仕訳は、その画面へ案内する', async () => {
  const { db, send, fiscalYearId } = setup()
  const { bookEntry } = await import('../../closing/entries.js')
  const id = db.transaction((tx) =>
    bookEntry(
      tx,
      { fiscalYearId, date: '2026-12-31', source: 'proration' },
      {
        ref: '1',
        description: '家事按分',
        lines: [
          { side: 'debit', accountId: 1, amount: 100 },
          { side: 'credit', accountId: 2, amount: 100 },
        ],
      },
    ),
  )
  expect(await send('POST', `/entries/${id}/unconfirm`)).toMatchObject({
    status: 400,
    body: { error: expect.stringContaining('家事按分の画面') },
  })
})

it('締めた年度に残った下書きは、確定も科目の変更も、請求書への充当もできない', async () => {
  const { db, send, fiscalYearId, issued, deposit } = setup()
  const { id } = issued()
  const draft = await deposit(110_000)
  const before = linesOf(db, draft.id)
  db.update(fiscalYears).set({ status: 'closed' }).where(eq(fiscalYears.id, fiscalYearId)).run()
  const line = db.select().from(journalLines).where(eq(journalLines.entryId, draft.id)).all()[1]
  const tries = [
    send('POST', `/entries/${draft.id}/confirm`),
    send('PATCH', `/lines/${line.id}`, { accountId: line.accountId, subAccountId: null }),
    send('POST', `/drafts/${draft.id}/settle`, { documentIds: [id] }),
  ]
  for (const r of await Promise.all(tries))
    expect(r).toMatchObject({
      status: 400,
      body: { error: expect.stringContaining('2026年度は締めている') },
    })
  expect(linesOf(db, draft.id)).toEqual(before)
  expect(getDocument(db, id).status).toBe('issued')
})

it('取引先を付けた売掛金や未払金は、その取引先の補助科目に入れて登録する。選んだ補助科目は変えない', async () => {
  const { db, send } = setup()
  const id = (name: string) => requireAccountIdByName(db, name)
  const counterpartyId = createCounterparty(db, { name: '青葉文具店' })
  const lines = async (credit: object, debit: object = {}) => {
    const { status, body } = await send('POST', '/entries', {
      entryDate: '2026-05-10',
      lines: [
        { side: 'debit', accountId: id('消耗品費'), counterpartyId, amount: 3_300, ...debit },
        { side: 'credit', accountId: id('未払金'), counterpartyId, amount: 3_300, ...credit },
      ],
    })
    expect(status).toBe(201)
    return getEntry(db, (body as unknown as { id: number }).id)!.lines.map((l) => [
      l.accountName,
      l.subAccountName,
    ])
  }
  expect(await lines({})).toEqual([
    ['消耗品費', null],
    ['未払金', '青葉文具店'],
  ])
  // 2回目も同じ補助科目
  expect(await lines({})).toEqual([
    ['消耗品費', null],
    ['未払金', '青葉文具店'],
  ])
  const card = createSubAccount(db, { accountId: id('未払金'), name: '仕事用カード' })
  expect(await lines({ subAccountId: card })).toEqual([
    ['消耗品費', null],
    ['未払金', '仕事用カード'],
  ])
  expect(await lines({ counterpartyId: null })).toEqual([
    ['消耗品費', null],
    ['未払金', null],
  ])
})
