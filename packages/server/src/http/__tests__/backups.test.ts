import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type {
  BookBackups,
  FoundBackup,
  ImportBookResult,
  ImportConflict,
  RestoreResult,
} from '@kanean/shared'
import { Hono } from 'hono'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createBook, listBooks, renameBook } from '../../books/resolve.js'
import { DbRouter, migrateControlDb } from '../../db/router.js'
import { createInitialFiscalYear, listFiscalYears } from '../../fiscalYear/setup.js'
import { FOLDER_NAME } from '../../ops/bookBackups.js'
import { backupRoutes } from '../backups.js'
import { apiErrorHandler } from '../errors.js'

let tmp: string
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-backups-'))
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

function start(name: string) {
  process.env.DATA_DIR = path.join(tmp, name)
  migrateControlDb()
  const router = new DbRouter()
  const app = new Hono()
  app.onError(apiErrorHandler)
  app.route('/', backupRoutes(router))
  const send = async <T>(method: string, url: string, body?: unknown) => {
    const res = await app.request(url, {
      method,
      ...(body !== undefined && { body: JSON.stringify(body) }),
    })
    return { status: res.status, body: (await res.json()) as T & { error?: unknown } }
  }
  return { router, send }
}

describe('控えの API', () => {
  it('いま控えて、その時点に戻せる', async () => {
    const { router, send } = start('mac')
    const { id } = createBook(router, 'マイ帳簿')
    const made = await send<{ backups: BookBackups }>('POST', `/books/${id}/backups`)
    expect(made.body.backups).toMatchObject({
      failure: null,
      copies: [{ entryCount: 0 }],
      folder: { chosen: false },
    })
    createInitialFiscalYear(router.bookDb(id), 2026)

    const [{ file, madeAt }] = made.body.backups.copies!
    const restored = await send<RestoreResult>('POST', `/books/${id}/backups/restore`, { file })
    expect(restored.body).toEqual({ madeAt, before: expect.stringMatching(/^2/) as string })
    expect(listFiscalYears(router.bookDb(id))).toEqual([])
    expect(
      (await send<{ backups: BookBackups }>('GET', `/books/${id}/backups`)).body.backups.copies,
    ).toHaveLength(2)

    expect((await send('GET', '/books/01ARZ3NDEKTSV4RRFFQ69G5FAV/backups')).status).toBe(404)
    expect(
      await send('POST', `/books/${id}/backups/restore`, { file: 'ない.sqlite' }),
    ).toMatchObject({
      status: 400,
      body: { error: 'その控えが見つかりません。一覧を読み直してください' },
    })
  })

  it('置き場所を変え、別のパソコンでそこから始める', async () => {
    const old = start('old')
    const { id } = createBook(old.router, 'マイ帳簿')
    const disk = path.join(tmp, 'disk')
    expect(await old.send('PUT', '/backup-folder', { path: disk })).toMatchObject({
      status: 400,
      body: { error: '選んだフォルダが見つかりません' },
    })
    fs.mkdirSync(disk)
    expect((await old.send('PUT', '/backup-folder', { path: disk })).status).toBe(200)

    const { router, send } = start('new')
    const { found } = (
      await send<{ found: FoundBackup[] }>('POST', '/backup-folder/find', { path: disk })
    ).body
    const from = { dir: found[0].dir, file: found[0].copies[0].file }
    expect(await send<ImportBookResult>('POST', '/backup-folder/import', from)).toMatchObject({
      status: 201,
      body: { bookId: id, outcome: 'same-id' },
    })
    // 続きの控えも、同じ場所に取る
    expect(
      (await send<{ backups: BookBackups }>('GET', `/books/${id}/backups`)).body.backups,
    ).toMatchObject({ folder: { path: path.join(disk, FOLDER_NAME) }, copies: [{}] })

    renameBook(router, id, '青葉デザイン')
    const again = await send<{ conflict: ImportConflict }>('POST', '/backup-folder/import', from)
    expect(again).toMatchObject({
      status: 409,
      body: {
        conflict: {
          incomingName: 'マイ帳簿',
          existingName: '青葉デザイン',
          incomingEntries: 0,
          existingEntries: 0,
        },
      },
    })
    expect((await send('POST', '/backup-folder/import', { ...from, mode: 'new' })).status).toBe(201)
    expect(listBooks(router)).toHaveLength(2)
  })
})
