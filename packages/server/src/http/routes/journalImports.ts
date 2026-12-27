import type {
  JournalImportPlan,
  JournalImportPreview,
  JournalImportResult,
  JournalImportView,
} from '@kanean/shared'
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import type { BookVariables } from '../../books/middleware.js'
import type { DbRouter } from '../../db/router.js'
import {
  importJournal,
  listJournalImports,
  previewJournal,
  undoJournalImport,
} from '../../journalImport/service.js'
import { DomainError } from '../errors.js'
import { bookHelpers, intParam } from '../helpers.js'

const id = z.number().int().positive()
const target = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('use'), accountId: id, subAccountId: id.nullable() }),
  z.object({ kind: z.literal('sub'), accountId: id }),
  z.object({ kind: z.literal('new'), statementItemId: id.nullable() }),
])
const planShape = z.object({
  layout: z
    .object({ header: z.array(z.string()).nullable(), roles: z.array(z.string().nullable()) })
    .nullish(),
  accounts: z.record(z.string(), target).optional(),
  subs: z.record(z.string(), z.record(z.string(), id.nullable())).optional(),
  taxes: z.record(z.string(), id.nullable()).optional(),
  years: z.array(z.number().int()).optional(),
  filed: z.array(z.number().int()).optional(),
  keepSame: z.boolean().optional(),
})

/** 送られたファイルと選び方。列の意味の正しさは、読むときに確かめる。 */
async function readForm(c: Context): Promise<{ file: File; buf: Buffer; plan: JournalImportPlan }> {
  const form = await c.req.formData().catch(() => null)
  const file = form?.get('file')
  if (!(file instanceof File)) throw new DomainError('CSV ファイルを渡してください')
  const plan = planShape.safeParse(JSON.parse(String(form!.get('plan') ?? '{}')))
  if (!plan.success) throw new DomainError('取り込み方の指定が正しくありません')
  return { file, buf: Buffer.from(await file.arrayBuffer()), plan: plan.data as JournalImportPlan }
}

/** ほかの会計ソフトの仕訳帳（CSV）の取り込み。body は multipart（file と、選び方の JSON の plan）。 */
export function journalImportsRoutes(router: DbRouter): Hono<{ Variables: BookVariables }> {
  const app = new Hono<{ Variables: BookVariables }>()
  const { dbOf } = bookHelpers(router)

  app.get('/journal-imports', (c) =>
    c.json({ imports: listJournalImports(dbOf(c)) } satisfies { imports: JournalImportView[] }),
  )
  app.post('/journal-imports/preview', async (c) => {
    const { buf, plan } = await readForm(c)
    return c.json(previewJournal(dbOf(c), buf, plan) satisfies JournalImportPreview)
  })
  app.post('/journal-imports', async (c) => {
    const { file, buf, plan } = await readForm(c)
    return c.json(importJournal(dbOf(c), buf, file.name, plan) satisfies JournalImportResult, 201)
  })
  app.delete('/journal-imports/:id', (c) => {
    const batch = intParam(c)
    if (batch == null) return c.json({ error: 'id が不正' }, 400)
    return c.json(undoJournalImport(dbOf(c), batch))
  })
  return app
}
