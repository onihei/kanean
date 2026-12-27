import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { findBook } from '../books/resolve.js'
import type { DbRouter } from '../db/router.js'
import {
  backupBook,
  changeBackupFolder,
  findBackups,
  importBackup,
  listBackups,
  restoreBackup,
} from '../ops/bookBackups.js'
import { ImportConflictError } from '../ops/importBook.js'
import { NotFoundError } from './errors.js'

const folderInput = z.object({ path: z.string().min(1) })
const copyInput = z.object({ file: z.string().min(1) })
const foundInput = z.object({
  dir: z.string().min(1),
  file: z.string().min(1),
  mode: z.enum(['auto', 'new', 'replace']).default('auto'),
})

/** 自動の控え（data-ops spec「自動の控え」）。帳簿のファイルそのものを扱うので、帳簿の解決（withBook）より前に置く。 */
export function backupRoutes(router: DbRouter): Hono {
  const app = new Hono()

  const bookOf = (c: Context) => {
    const book = findBook(router, c.req.param('id')!)
    if (!book) throw new NotFoundError('帳簿が見つかりません')
    return book
  }
  const read = async <T>(c: Context, schema: z.ZodType<T>): Promise<T> => {
    const parsed = schema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) throw new Error('送られた内容が足りません')
    return parsed.data
  }

  app.get('/books/:id/backups', async (c) =>
    c.json({ backups: await listBackups(router, bookOf(c).id) }),
  )
  app.post('/books/:id/backups', async (c) => {
    const book = bookOf(c)
    await backupBook(router, book)
    return c.json({ backups: await listBackups(router, book.id) })
  })
  app.post('/books/:id/backups/restore', async (c) =>
    c.json(await restoreBackup(router, bookOf(c).id, (await read(c, copyInput)).file)),
  )

  app.put('/backup-folder', async (c) => {
    await changeBackupFolder(router, (await read(c, folderInput)).path)
    return c.json({ ok: true })
  })
  app.post('/backup-folder/find', async (c) =>
    c.json({ found: await findBackups((await read(c, folderInput)).path) }),
  )
  app.post('/backup-folder/import', async (c) => {
    const { mode, ...from } = await read(c, foundInput)
    try {
      return c.json(await importBackup(router, from, mode), 201)
    } catch (e) {
      if (e instanceof ImportConflictError) return conflictResponse(c, e)
      throw e
    }
  })

  return app
}

/** 同じ帳簿がもうあるときの答え。黙って置換も採番もせず、選ぶための材料（いつの、何件の帳簿か）を返す（design.md §5）。 */
export function conflictResponse(c: Context, { conflict }: ImportConflictError): Response {
  const message = '同じ帳簿がもうあります。別の帳簿として取り込むか、置き換えるかを選んでください'
  return c.json({ error: { code: 'book_id_conflict', message }, conflict }, 409)
}
