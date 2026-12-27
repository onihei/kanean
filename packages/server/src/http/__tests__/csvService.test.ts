import type { CsvImportResult, CsvReading, LinkedService } from '@kanean/shared'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import iconv from 'iconv-lite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BookVariables } from '../../books/middleware.js'
import { fiscalYears } from '../../db/data/schema.js'
import { seedDataPlane } from '../../db/data/seed.js'
import { DbRouter } from '../../db/router.js'
import { apiRoutes } from '../api.js'
import { apiErrorHandler } from '../errors.js'

/** 一覧に無い銀行の CSV を渡して、読み方を確かめ、登録し、取り込むまで（csv-import spec）。 */

let tmp: string
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-csv-service-'))
  process.env.DATA_DIR = tmp
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

function setup() {
  const router = new DbRouter()
  const db = router.bookDb('u_csv')
  seedDataPlane(db)
  db.insert(fiscalYears)
    .values({ startDate: '2026-01-01', endDate: '2026-12-31', status: 'open', createdAt: 'x' })
    .run()
  const app = new Hono<{ Variables: BookVariables }>()
  app.use('*', async (c, next) => {
    c.set('bookId', 'u_csv')
    await next()
  })
  app.onError(apiErrorHandler)
  app.route('/', apiRoutes(router))
  const post = (url: string, body: BodyInit) => app.request(url, { method: 'POST', body })
  return {
    app,
    post,
    send: (url: string, json: unknown, method = 'POST') =>
      app.request(url, {
        method,
        body: JSON.stringify(json),
        headers: { 'content-type': 'application/json' },
      }),
  }
}

const FILE = iconv.encode(
  [
    '取引日,お取引内容,お引出金額,お預入金額,残高',
    '2026.05.01,給付金,,100000,100000',
    '2026.05.20,水道局,1100,,98900',
  ].join('\r\n'),
  'Shift_JIS',
)

describe('一覧に無い銀行の CSV', () => {
  it('読み方の推測 → 登録 → 取込', async () => {
    const { post, send } = setup()
    const reading = (await (
      await post('/import-formats/read', new Uint8Array(FILE))
    ).json()) as CsvReading
    expect(reading).toMatchObject({
      layout: { roles: ['date', 'text', 'out', 'in', 'balance'] },
      result: { count: 2, totalIn: 100000, totalOut: 1100, balanceLinked: true },
    })

    const created = await send('/services/csv', {
      name: '青葉信用金庫',
      kind: 'bank',
      layout: reading.layout,
    })
    expect(created.status).toBe(201)
    const { service } = (await created.json()) as { service: LinkedService }

    const url = `/import?${new URLSearchParams({ sourceType: service.serviceKey, accountRef: service.accountRef })}`
    const first = (await (await post(url, new Uint8Array(FILE))).json()) as CsvImportResult
    expect(first).toMatchObject({
      import: { inserted: 2, errorCount: 0 },
      journalized: { drafted: 2 },
    })
    expect(
      ((await (await post(url, new Uint8Array(FILE))).json()) as CsvImportResult).import,
    ).toMatchObject({ inserted: 0, skippedDup: 2 })
  })

  it('選び直した読み方で、もう一度読む', async () => {
    const { post } = setup()
    const layout = { header: null, roles: ['date', 'text', 'in', 'out', null], outValues: [] }
    const reading = (await (
      await post(
        `/import-formats/read?${new URLSearchParams({ layout: JSON.stringify(layout) })}`,
        new Uint8Array(FILE),
      )
    ).json()) as CsvReading
    expect(reading.result).toMatchObject({ totalIn: 1100, totalOut: 100000, balanceLinked: null })
  })

  it('登録と違う形の CSV は、理由を付けて断る', async () => {
    const { post, send } = setup()
    const { layout } = (await (
      await post('/import-formats/read', new Uint8Array(FILE))
    ).json()) as CsvReading
    const { service } = (await (
      await send('/services/csv', { name: '青葉信用金庫', kind: 'bank', layout })
    ).json()) as { service: LinkedService }
    const res = await post(
      `/import?${new URLSearchParams({ sourceType: service.serviceKey, accountRef: service.accountRef })}`,
      'ご利用日,ご利用店名,ご利用金額\n2026/05/01,文具店,1000',
    )
    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: string }).error).toContain(
      '別の銀行・カードの明細かもしれません',
    )
  })

  it('読み方を直すと、次の取込から効く。足りない読み方や種類は 400', async () => {
    const { post, send } = setup()
    const { layout } = (await (
      await post('/import-formats/read', new Uint8Array(FILE))
    ).json()) as CsvReading
    expect((await send('/services/csv', { name: '青葉', kind: 'ec', layout })).status).toBe(400)
    expect(
      (
        await send('/services/csv', {
          name: '青葉',
          kind: 'bank',
          layout: { ...layout, roles: [] },
        })
      ).status,
    ).toBe(400)
    expect((await send('/services/csv', { name: '青葉', kind: 'bank', layout })).status).toBe(201)
    expect(
      (await send('/import-formats/1', { layout: { ...layout, roles: ['date'] } }, 'PATCH')).status,
    ).toBe(400)
    expect(
      (
        await send(
          '/import-formats/1',
          { layout: { ...layout, roles: ['date', null, 'out', 'in', 'balance'] } },
          'PATCH',
        )
      ).status,
    ).toBe(200)
    await post('/import?sourceType=format:1&accountRef=format:1-1', new Uint8Array(FILE))
  })
})
