import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import type { DocumentDetail, DocumentInput } from '@kanean/shared'
import type { BookVariables } from '../../books/middleware.js'
import { DbRouter } from '../../db/router.js'
import { BOOK, invoice, openBook, useTempData } from '../../documents/__tests__/book.js'
import { createCounterparty } from '../../masters/counterparties.js'
import { apiErrorHandler } from '../errors.js'
import { documentsRoutes } from '../routes/documents.js'

useTempData()

function setup() {
  const router = new DbRouter()
  const { db } = openBook(router)
  const app = new Hono<{ Variables: BookVariables }>()
  app.use('*', async (c, next) => {
    c.set('bookId', BOOK)
    await next()
  })
  app.onError(apiErrorHandler)
  app.route('/', documentsRoutes(router))
  const send = (method: string, path: string, body: unknown = {}) =>
    app.request(path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  return { app, db, send, post: (path: string, body?: unknown) => send('POST', path, body) }
}

describe('書類の API', () => {
  it('下書き → 直す → 発行 → 控えの PDF → 入金 → 取り消し', async () => {
    const { app, db, send, post } = setup()
    const counterpartyId = createCounterparty(db, { name: '株式会社ソラノワ' })
    const { document: draft } = (await (
      await app.request(`/documents/prefill?docType=invoice&counterpartyId=${counterpartyId}`)
    ).json()) as { document: DocumentInput }
    const { id } = (await (await post('/documents', draft)).json()) as { id: number }
    expect((await send('PUT', `/documents/${id}`, invoice({ counterpartyId }))).status).toBe(200)
    expect(
      await (await post('/documents/check', { ...invoice({ counterpartyId }), id })).json(),
    ).toMatchObject({ problems: [], totals: { total: 110_000 } })
    expect((await post(`/documents/${id}/issue`)).status).toBe(200)

    const paper = await app.request(`/documents/${id}/paper.pdf`)
    expect(paper.headers.get('content-type')).toBe('application/pdf')
    expect(decodeURIComponent(paper.headers.get('content-disposition')!)).toContain(
      '20260331_株式会社ソラノワ_請求書_2026-001.pdf',
    )

    expect(
      await (
        await post(`/documents/${id}/collect`, { paymentDate: '2026-04-30', amount: 109_670 })
      ).json(),
    ).toMatchObject({ result: { amount: 109_670, fee: 330 } })
    expect((await post(`/documents/${id}/uncollect`)).status).toBe(200)
    const { document } = (await (await app.request(`/documents/${id}`)).json()) as {
      document: DocumentDetail
    }
    expect(document).toMatchObject({
      status: 'issued',
      counterpartyName: '株式会社ソラノワ',
      copies: [{}],
    })
  })

  it('保存していない内容の紙面を返す', async () => {
    const { post } = setup()
    const res = await post('/documents/preview', invoice())
    expect(res.headers.get('content-type')).toBe('application/pdf')
    expect(
      Buffer.from(await res.arrayBuffer())
        .subarray(0, 5)
        .toString(),
    ).toBe('%PDF-')
  })

  it('発行できないときは 400 で理由を返す', async () => {
    const { post } = setup()
    const { id } = (await (await post('/documents', invoice())).json()) as { id: number }
    const res = await post(`/documents/${id}/issue`)
    expect([res.status, await res.json()]).toEqual([400, { error: '宛先を選んでください' }])
  })
})
