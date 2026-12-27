import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BOOK_HEADER } from '@kanean/shared'
import { createApp } from '../app.js'
import { createBook } from '../books/resolve.js'
import { setAppMode } from '../appMode/appMode.js'

/**
 * 合成後のアプリ（createApp）の回帰テスト。ドメイン別ルーターの単体テストは
 * 「自分のルートだけを載せたアプリ」で走るため、**マウントの組み合わせで起きる衝突**は見えない。
 */

let tmp: string
let saved: string | undefined
beforeEach(() => {
  saved = process.env.DATA_DIR
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-app-'))
  process.env.DATA_DIR = tmp
})
afterEach(() => {
  process.env.DATA_DIR = saved
  fs.rmSync(tmp, { recursive: true, force: true })
})

const UFJ_CSV = [
  '"日付","摘要","摘要内容","支払い金額","預かり金額","差引残高"',
  '"2026/12/1","口座振替","デンワリヨウ","5,500","","94,500"',
  '"2026/12/2","振込","ミナト","","110,000","204,500"',
].join('\r\n')

describe('createApp のルート合成', () => {
  it('同じ method+path を2つのルーターが取り合っていない（先勝ちで片方が黙って死ぬ）', () => {
    const { app } = createApp()
    // ミドルウェア（ALL）は対象外。ルートごとのハンドラは1本ずつ登録される規約。
    const seen = new Map<string, number>()
    for (const r of app.routes) {
      if (r.method === 'ALL') continue
      const key = `${r.method} ${r.path}`
      seen.set(key, (seen.get(key) ?? 0) + 1)
    }
    expect([...seen].filter(([, n]) => n > 1).map(([k]) => k)).toEqual([])
  })

  it('CSV 明細取込が帳簿 zip の取り込みに横取りされず、draft まで届く', async () => {
    const { app } = createApp()
    const post = (p: string, body: BodyInit, json = true) =>
      app.request(p, {
        method: 'POST',
        body,
        headers: json ? { 'Content-Type': 'application/json' } : {},
      })
    await post('/api/fiscal-years', JSON.stringify({ year: 2026 }))
    const svc = (await (
      await post('/api/services', JSON.stringify({ serviceKey: 'bank_ufj' }))
    ).json()) as {
      service: { accountRef: string }
    }

    // UFJ は Shift_JIS だが、金額・日付の列は ASCII なので UTF-8 バイト列のままでも行は成立する。
    const res = await post(
      `/api/import?sourceType=bank_ufj&accountRef=${svc.service.accountRef}`,
      UFJ_CSV,
      false,
    )
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      import: { inserted: number }
      journalized: { drafted: number }
    }
    expect(body.import.inserted).toBe(2)
    expect(body.journalized.drafted).toBe(2)
  })

  it('帳簿が2冊あっても、共有定数のヘッダで対象帳簿が解決される', async () => {
    const { app, router } = createApp()
    setAppMode(router, 'office')
    const second = createBook(router, '顧問先B')

    expect((await app.request('/api/accounts')).status).toBe(400) // どちらか推測しない
    const res = await app.request('/api/accounts', { headers: { [BOOK_HEADER]: second.id } })
    expect(res.status).toBe(200)
  })
})
