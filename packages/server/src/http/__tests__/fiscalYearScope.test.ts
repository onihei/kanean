import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import { DbRouter } from '../../db/router.js'
import { apiRoutes } from '../api.js'
import { apiErrorHandler } from '../errors.js'
import type { BookVariables } from '../../books/middleware.js'

/**
 * 会計年度の選択を HTTP 層で確認する（[[closing]]）。
 * 参照とファイル出力は締めた年度も選べる。更新は開いている年度だけ。起票先は取引日で決まる。
 */

let tmp: string
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-yearscope-'))
  process.env.DATA_DIR = tmp
  vi.useFakeTimers({ now: new Date(2027, 0, 15), toFake: ['Date'] })
})
afterEach(() => {
  vi.useRealTimers()
  fs.rmSync(tmp, { recursive: true, force: true })
})

type Json = { [k: string]: any } // eslint-disable-line @typescript-eslint/no-explicit-any

async function setup() {
  // createApp はプロセス共有の DbRouter を使うので、テストごとに自前のルーターへ配線する。
  const app = new Hono<{ Variables: BookVariables }>()
  app.use('*', async (c, next) => {
    c.set('bookId', 'b_yearscope')
    await next()
  })
  app.onError(apiErrorHandler)
  app.route('/api', apiRoutes(new DbRouter()))
  const call = async (method: string, p: string, opts: { body?: unknown; year?: number } = {}) => {
    const res = await app.request(`/api${p}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(opts.year ? { 'X-Fiscal-Year': String(opts.year) } : {}),
      },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    })
    const type = res.headers.get('content-type') ?? ''
    return {
      status: res.status,
      type,
      json: (type.includes('json') ? await res.json() : {}) as Json,
    }
  }
  const get = (p: string, year?: number) => call('GET', p, { year })
  const post = (p: string, body: unknown = {}, year?: number) => call('POST', p, { body, year })

  await post('/fiscal-years', { year: 2026 })
  const accounts = (await get('/accounts')).json.accounts as { id: number; name: string }[]
  const id = (name: string): number => accounts.find((a) => a.name === name)!.id
  const sale = (entryDate: string, amount: number) =>
    post('/entries', {
      entryDate,
      description: '売上',
      status: 'confirmed',
      lines: [
        { side: 'debit', accountId: id('普通預金'), amount },
        { side: 'credit', accountId: id('売上高'), amount },
      ],
    })
  const sales = async (year?: number): Promise<number> =>
    ((await get('/entries', year)).json.entries as { lines: { side: string; amount: number }[] }[])
      .flatMap((e) => e.lines)
      .filter((l) => l.side === 'debit')
      .reduce((sum, l) => sum + l.amount, 0)
  return { get, post, call, id, sale, sales }
}

describe('会計年度の選択', () => {
  it('前年度を締めずに翌年度を始めると、始まっている新しい年度が既定になる', async () => {
    const { get, post } = await setup()
    const next = await post('/fiscal-years/next')
    expect(next.status).toBe(200)
    expect(next.json.fiscalYear).toMatchObject({ year: 2027, isDefault: true, isProvisional: true })

    const years = (await get('/fiscal-years')).json.fiscalYears
    expect(years).toMatchObject([
      { year: 2026, status: 'open', isDefault: false, isProvisional: false },
      { year: 2027, status: 'open', isDefault: true, isProvisional: true },
    ])
  })

  it('起票先は取引日で決まり、参照はヘッダで選んだ年度になる', async () => {
    const { post, sale, sales } = await setup()
    await post('/fiscal-years/next')
    expect((await sale('2026-12-28', 100_000)).status).toBe(201)
    expect((await sale('2027-01-10', 30_000)).status).toBe(201)

    expect(await sales()).toBe(30_000)
    expect(await sales(2027)).toBe(30_000)
    expect(await sales(2026)).toBe(100_000)
  })

  it('前年度に仕訳を足すと、翌年度の開始残高に反映される', async () => {
    const { get, post, id, sale } = await setup()
    await post('/fiscal-years/next')
    await sale('2026-12-28', 100_000)
    const opening = (await get('/opening-balances', 2027)).json
    expect(opening.provisional).toBe(true)
    expect(
      opening.balances.find((b: { accountId: number }) => b.accountId === id('普通預金')),
    ).toMatchObject({ amount: 100_000 })
    expect((await get('/reports/bs', 2027)).json.report).toMatchObject({
      balanced: true,
      totalAssets: 100_000,
    })
  })

  it('締めた年度は参照と帳票の出力ができ、更新は理由つきで断る', async () => {
    const { get, post, call, sale, sales } = await setup()
    await sale('2026-12-28', 100_000)
    expect((await post('/closing/rollover', { confirm: true }, 2026)).status).toBe(200)

    expect(await sales(2026)).toBe(100_000)
    expect((await get('/reports/pl', 2026)).json.report.netIncome).toBe(100_000)
    const csv = await get('/reports/pl.csv', 2026)
    expect(csv).toMatchObject({ status: 200, type: expect.stringContaining('text/csv') })
    const pdf = await get('/tax-return/blue-statement.pdf', 2026)
    expect(pdf).toMatchObject({ status: 200, type: 'application/pdf' })

    const refused = await post('/fixed-assets/post-depreciation', {}, 2026)
    expect(refused.status).toBe(400)
    expect(refused.json.error).toContain('2026年度は締めているため変更できません')
    const late = await sale('2026-12-30', 1)
    expect(late.status).toBe(400)
    expect(late.json.error).toContain('締めた2026年度の日付です')

    const [closed] = (await get('/fiscal-years')).json.fiscalYears as { id: number }[]
    expect((await call('POST', `/closing/reopen/${closed.id}`, { body: {} })).status).toBe(200)
    expect((await sale('2026-12-30', 1)).status).toBe(201)
  })

  it('帳簿に無い年度を指定したら 400（別の年度の数字を返さない）', async () => {
    const { get } = await setup()
    for (const p of ['/reports/pl', '/entries', '/reports/pl.csv']) {
      const res = await get(p, 2020)
      expect(res.status).toBe(400)
      expect(res.json).toEqual({ error: '2020年度はこの帳簿にありません' })
    }
  })

  it('ファイル出力はクエリでも年度を選べる（ヘッダを付けられないリンク用）', async () => {
    const { get, post, sale } = await setup()
    await sale('2026-12-28', 100_000)
    await post('/fiscal-years/next')
    const [a, b] = [
      await get('/reports/pl.csv?fiscalYear=2026'),
      await get('/reports/pl.csv?fiscalYear=2020'),
    ]
    expect(a.status).toBe(200)
    expect(b.status).toBe(400)
  })

  it('確認待ちの仕訳は、選んだ年度によらず開いている年度の分をまとめて出す', async () => {
    const { get, post, id } = await setup()
    await post('/fiscal-years/next')
    const draft = (entryDate: string) =>
      post('/entries', {
        entryDate,
        status: 'draft',
        lines: [
          { side: 'debit', accountId: id('通信費'), amount: 100 },
          { side: 'credit', accountId: id('現金'), amount: 100 },
        ],
      })
    await draft('2027-01-05')
    await draft('2026-12-30')
    const dates = ((await get('/drafts', 2027)).json.drafts as { entryDate: string }[]).map(
      (d) => d.entryDate,
    )
    expect(dates.sort()).toEqual(['2026-12-30', '2027-01-05'])
  })
})
