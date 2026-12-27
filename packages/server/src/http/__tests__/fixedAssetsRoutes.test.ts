import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import type { AssetRegister } from '@kanean/shared'
import type { BookVariables } from '../../books/middleware.js'
import { requireAccountIdByName } from '../../db/lookups.js'
import { DbRouter } from '../../db/router.js'
import { asset, buy, closeYear, useBook } from '../../fixedAssets/__tests__/book.js'
import { apiRoutes } from '../api.js'
import { apiErrorHandler } from '../errors.js'

const book = useBook()

function setup() {
  const db = book(2024, 2025)
  const app = new Hono<{ Variables: BookVariables }>()
  app.use('*', async (c, next) => {
    c.set('bookId', 'u_assets_1')
    await next()
  })
  app.onError(apiErrorHandler)
  app.route('/', apiRoutes(new DbRouter()))
  const call = async (method: string, path: string, body?: unknown, year = 2024) => {
    const headers = { 'content-type': 'application/json', 'X-Fiscal-Year': String(year) }
    const res = await app.request(path, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const type = res.headers.get('content-type') ?? ''
    return { status: res.status, body: type.includes('json') ? await res.json() : await res.text() }
  }
  const register = async (year = 2024) =>
    (await call('GET', '/fixed-assets', undefined, year)).body.register as AssetRegister
  return { db, call, register }
}

describe('固定資産の API', () => {
  it('経費に入れた購入から登録し、償却し、売って、取り消すまで', async () => {
    const { db, call, register } = setup()
    const entryId = buy(db, '2024-03-10', '消耗品費', 250_000, 'モニター')
    const [candidate] = (await register()).candidates
    expect(candidate).toMatchObject({ entryId, lineNo: 1, kind: 'expense', amount: 250_000 })

    const input = asset(db, {
      name: 'モニター',
      acquisitionCost: 250_000,
      acquiredDate: '2024-03-10',
    })
    const preview = await call('POST', '/fixed-assets/preview', input)
    expect(preview.body.preview.methods[0]).toMatchObject({
      method: 'minor_special',
      expense: 250_000,
      refused: null,
    })

    const created = await call('POST', '/fixed-assets', {
      ...input,
      purchase: { entryId, lineNo: 1 },
    })
    expect(created.status).toBe(201)
    const { id } = created.body
    expect(await register()).toMatchObject({
      year: 2024,
      candidates: [],
      checks: [{ accountName: '工具器具備品', books: 250_000, register: 250_000 }],
      posting: { count: 1, upToDate: false },
    })

    expect((await call('POST', '/fixed-assets/post-depreciation', {})).body.result).toMatchObject({
      posted: 1,
      totalDepreciation: 41_667,
    })
    const sale = {
      kind: 'sale',
      date: '2024-08-31',
      price: 200_000,
      accountId: requireAccountIdByName(db, '普通預金'),
    }
    const planned = await call('POST', `/fixed-assets/${id}/disposal/preview`, sale)
    expect(planned.body.preview).toMatchObject({ bookValue: 225_000, gain: -25_000 })
    expect((await register()).assets[0].disposal).toBeNull()
    expect((await call('POST', `/fixed-assets/${id}/disposal`, sale)).status).toBe(200)
    expect((await register()).assets[0]).toMatchObject({
      lock: 'disposed',
      disposal: { gain: -25_000 },
    })
    expect((await call('DELETE', `/fixed-assets/${id}/disposal`)).status).toBe(200)
    expect((await call('DELETE', `/fixed-assets/${id}`)).status).toBe(200)
    expect((await register()).assets).toEqual([])
  })

  it('候補から外すのは、選んだ年度だけ', async () => {
    const { db, call, register } = setup()
    const entryId = buy(db, '2024-03-10', '消耗品費', 250_000)
    expect(
      (await call('PUT', `/fixed-assets/candidates/${entryId}`, { notAsset: true })).status,
    ).toBe(200)
    expect((await register()).candidates).toEqual([])
  })

  it('開業費の償却額は、選んだ年度に入る', async () => {
    const { db, call, register } = setup()
    const { body } = await call(
      'POST',
      '/fixed-assets',
      asset(db, {
        name: '開業費',
        account: '開業費',
        acquisitionCost: 80_000,
        depreciationMethod: 'voluntary',
        usefulLife: null,
      }),
    )
    expect(
      (await call('PUT', `/fixed-assets/${body.id}/chosen-amount`, { amount: 30_000 }, 2025))
        .status,
    ).toBe(200)
    expect((await register(2024)).assets[0]).toMatchObject({ bookValue: 80_000 })
    expect((await register(2025)).assets[0]).toMatchObject({ bookValue: 50_000 })
  })

  it('締めた年度では償却の額も候補も変えられないが、台帳と CSV は見られる', async () => {
    const { db, call, register } = setup()
    const { body } = await call(
      'POST',
      '/fixed-assets',
      asset(db, { name: '=作業台', usefulLife: 5 }),
    )
    closeYear(db, 2024)
    expect(
      (await call('PUT', `/fixed-assets/${body.id}/chosen-amount`, { amount: 1 })).status,
    ).toBe(400)
    expect((await call('PUT', '/fixed-assets/candidates/1', { notAsset: true })).status).toBe(400)
    expect((await register()).assets).toHaveLength(1)
    const csv = await call('GET', '/reports/fixed-assets.csv')
    expect(csv.status).toBe(200)
    expect(csv.body).toContain(
      '工具器具備品,1,2024-01-01,2024-01-01,1000000,定額法,5,1000000,200000,100,200000,800000',
    )
  })

  it('入力の誤りは 400 と理由、無い資産は 404', async () => {
    const { db, call } = setup()
    expect(await call('POST', '/fixed-assets', asset(db, { name: '' }))).toEqual({
      status: 400,
      body: { error: '名称を入れてください' },
    })
    expect(await call('POST', '/fixed-assets')).toEqual({
      status: 400,
      body: { error: 'JSON body が必要' },
    })
    expect((await call('GET', '/fixed-assets/99/schedule')).status).toBe(404)
    expect((await call('PUT', '/fixed-assets/99', asset(db))).status).toBe(404)
  })
})
