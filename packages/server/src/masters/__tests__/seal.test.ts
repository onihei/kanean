import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { attachmentDir } from '../../config.js'
import { seedDataPlane } from '../../db/data/seed.js'
import { DbRouter, type DataDb } from '../../db/router.js'
import { renderDocument } from '../../pdf/documentPaper.js'
import { getSeal, removeSeal, setSeal } from '../seal.js'

const BOOK = '01ARZ3NDEKTSV4RRFFQ69G5FAV'
let tmp: string
let db: DataDb
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-seal-'))
  process.env.DATA_DIR = tmp
  db = new DbRouter().bookDb(BOOK)
  seedDataPlane(db)
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

/** 一辺 side の、赤い四角の PNG。 */
function png(side: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const [size, crc] = [Buffer.alloc(4), Buffer.alloc(4)]
    size.writeUInt32BE(data.length)
    crc.writeUInt32BE(crc32(body))
    return Buffer.concat([size, body, crc])
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(side, 0)
  head.writeUInt32BE(side, 4)
  head.set([8, 2, 0, 0, 0], 8)
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(side * 3, Buffer.from([200, 30, 30]))])
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: side }, () => row)))),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
const file = (bytes: Buffer, contentType = 'image/png') => ({
  fileName: '印.png',
  contentType,
  bytes,
})
const paper = () =>
  renderDocument(db, BOOK, {
    docType: 'invoice',
    docNo: '1',
    issueDate: '2026-12-01',
    lines: [{ description: '保守', quantity: 1, unitPrice: 1000, taxRate: 10 }],
  })

describe('請求書に載せる角印・ロゴ', () => {
  it('登録すると紙面に載り、差し替えると前のファイルは残らず、外すと元の紙面に戻る', async () => {
    const plain = await paper()
    await setSeal(db, BOOK, file(png(8)))
    const sealed = await paper()
    expect(sealed.length).toBeGreaterThan(plain.length)
    await setSeal(db, BOOK, file(png(12)))
    expect(fs.readdirSync(attachmentDir(BOOK))).toHaveLength(1)
    removeSeal(db, BOOK)
    expect(getSeal(db)).toBeNull()
    expect(fs.readdirSync(attachmentDir(BOOK))).toEqual([])
    expect(Buffer.from(await paper()).equals(Buffer.from(plain))).toBe(true)
  })

  it('画像でないもの、大きすぎるものは断り、前の画像を残す', async () => {
    const { id } = await setSeal(db, BOOK, file(png(8)))
    await expect(
      setSeal(db, BOOK, file(Buffer.from('%PDF-1.4'), 'application/pdf')),
    ).rejects.toThrow('PNG か JPEG の画像を選んでください')
    await expect(setSeal(db, BOOK, file(Buffer.from('not an image')))).rejects.toThrow(
      'この画像は読み取れません',
    )
    await expect(setSeal(db, BOOK, file(png(2001)))).rejects.toThrow('2,000ピクセルまで')
    expect(getSeal(db)!.id).toBe(id)
  })

  it('ファイルが無くなっていても、請求書は作れる', async () => {
    await setSeal(db, BOOK, file(png(8)))
    fs.rmSync(attachmentDir(BOOK), { recursive: true })
    expect((await paper()).length).toBeGreaterThan(0)
  })
})
