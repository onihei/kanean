import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { Hono } from 'hono'
import { tmpDir } from '../config.js'
import type { DbRouter } from '../db/router.js'
import { backupBooks } from '../ops/bookBackups.js'
import {
  importBookData,
  ImportConflictError,
  ImportValidationError,
  type ImportMode,
} from '../ops/importBook.js'
import { conflictResponse } from './backups.js'

/**
 * エクスポート zip の取り込み API（restorable-export）。`GET /api/export` の対であり、
 * 「エクスポートは復元可能な持ち出しである」を成立させる側（data-ops spec）。
 *
 * **`withBook` より前にマウントする**（bookRoutes と同じ理由）。取り込みは control plane への
 * 帳簿登録であって、対象帳簿を指定して行う操作ではない。取り込み先が「まだ帳簿が無い環境」で
 * あることも普通にあるので、帳簿解決を前提にしてはならない。
 *
 * ボディは **zip の生バイト列**（multipart にしない）。multipart は formData() で全体をメモリに
 * 載せるが、証憑を含むエクスポートは数百MBになりうる。生ボディならディスクへストリームで
 * 落とせて、以降は ops/importBook がファイルとして扱える。
 */

/** 受け付ける zip の上限。ライタ（ops/zip.ts）が ZIP64 非対応で 4GB 未満しか書けないため、これを超える入力は自前のエクスポートではありえない。 */
const MAX_ZIP_BYTES = 0xffffffff

const MODES: ImportMode[] = ['auto', 'new', 'replace']

export function importRoutes(router: DbRouter): Hono {
  const app = new Hono()

  app.post('/books/import', async (c) => {
    const rawMode = c.req.query('mode') ?? 'auto'
    if (!MODES.includes(rawMode as ImportMode)) {
      return c.json(
        {
          error: {
            code: 'validation_error',
            message: 'mode は auto / new / replace のいずれかです',
          },
        },
        400,
      )
    }
    const body = c.req.raw.body
    if (!body) {
      return c.json(
        { error: { code: 'validation_error', message: 'zip ファイルを選んでください' } },
        400,
      )
    }

    // 受信は $DATA_DIR/tmp/（export と同じ。同一FS なので配置が rename で済み、権限も一貫する）。
    const tmpZip = path.join(tmpDir(), `import-${randomUUID()}.zip`)
    fs.mkdirSync(path.dirname(tmpZip), { recursive: true })
    try {
      let received = 0
      const counted = Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0])
      counted.on('data', (chunk: Buffer) => {
        received += chunk.length
        if (received > MAX_ZIP_BYTES) counted.destroy(new Error('zip が大きすぎます'))
      })
      await pipeline(counted, fs.createWriteStream(tmpZip))

      // 置き換える前の内容にも、控えの一覧から戻れるようにする。
      if (rawMode === 'replace') await backupBooks(router)
      const result = await importBookData(router, tmpZip, { mode: rawMode as ImportMode })
      return c.json(result, 201)
    } catch (e) {
      if (e instanceof ImportConflictError) return conflictResponse(c, e)
      if (e instanceof ImportValidationError) {
        // 取り込めない理由は利用者が対処できる情報なので、そのまま返す（既存データは無傷）。技術的な理由は記録にだけ残す。
        if (e.cause !== undefined) console.warn('[import] 取り込めない zip', e.cause)
        return c.json({ error: { code: 'invalid_export', message: e.message } }, 400)
      }
      console.error('[import] 取り込みに失敗', e)
      return c.json(
        {
          error: {
            code: 'import_failed',
            message: '取り込めませんでした。いまの帳簿は変わっていません',
          },
        },
        500,
      )
    } finally {
      fs.rmSync(tmpZip, { force: true })
    }
  })

  return app
}
