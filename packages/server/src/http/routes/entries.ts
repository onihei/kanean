import type { AuditLogPage, BulkEditInput, EntryListPage } from '@kanean/shared'
import { Hono } from 'hono'
import type { DbRouter } from '../../db/router.js'
import type { BookVariables } from '../../books/middleware.js'
import { auditLogPage, listAuditLogs } from '../../journal/audit.js'
import { bulkEdit, revertBulkEdit } from '../../journal/bulkEdit.js'
import { updateLineAccount, confirmEntry, confirmEntriesBatch } from '../../journal/confirm.js'
import { createManualEntry, type CreateManualEntryInput } from '../../journal/manualEntry.js'
import {
  listEntriesPage,
  getEntry,
  recallEntries,
  updateEntry,
  unconfirmEntry,
  deleteEntry,
  requireStandalone,
  type UpdateEntryInput,
} from '../../journal/entries.js'
import { placeByPartner } from '../../masters/subAccounts.js'
import { bookHelpers, intParam, parseEntriesFilter } from '../helpers.js'

const isIds = (ids: unknown): ids is number[] =>
  Array.isArray(ids) && ids.length > 0 && ids.every((id) => Number.isInteger(id) && id > 0)

/**
 * 仕訳ルート（起票・確定・編集・削除・監査ログ）。
 * issue #114 で api.ts から分割（ハンドラは逐語移動・挙動不変）。
 */
export function entriesRoutes(router: DbRouter): Hono<{ Variables: BookVariables }> {
  const app = new Hono<{ Variables: BookVariables }>()
  const { dbOf, withYearOrNull } = bookHelpers(router)

  app.patch('/lines/:lineId', async (c) => {
    const lineId = intParam(c, 'lineId')
    if (lineId == null) return c.json({ error: 'id が不正' }, 400)
    const body = (await c.req.json().catch(() => null)) as {
      accountId?: number
      subAccountId?: number | null
      taxCategoryId?: number | null
    } | null
    if (!body || typeof body !== 'object') return c.json({ error: 'JSON body が必要' }, 400)
    updateLineAccount(dbOf(c), lineId, body)
    return c.json({ ok: true })
  })

  // 手入力・複合仕訳の起票（borrowN:creditM、貸借一致・期間ゲートは createManualEntry が検証）。
  app.post('/entries', async (c) => {
    const body = (await c.req.json().catch(() => null)) as Omit<
      CreateManualEntryInput,
      'fiscalYearId'
    > | null
    if (!body || !Array.isArray(body.lines))
      return c.json({ error: 'lines を含む JSON body が必要' }, 400)
    const db = dbOf(c)
    const id = db.transaction(() =>
      createManualEntry(db, {
        ...body,
        lines: placeByPartner(db, body.lines),
        fiscalYearId: undefined,
      }),
    )
    return c.json({ id }, 201)
  })

  app.post('/entries/:id/confirm', (c) => {
    const id = intParam(c)
    if (id == null) return c.json({ error: 'id が不正' }, 400)
    confirmEntry(dbOf(c), id)
    return c.json({ ok: true })
  })

  // 一括確定（例外ベースレビュー）。1件ずつ独立に確定し、失敗行はエラーを記録して続行＝部分成功を許す。
  app.post('/entries/confirm-batch', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { ids?: unknown } | null
    const ids = body?.ids
    if (!Array.isArray(ids) || ids.length === 0)
      return c.json({ error: 'ids（正整数の配列）が必要' }, 400)
    if (ids.length > 500) return c.json({ error: 'ids は最大500件までです' }, 400)
    if (!ids.every((v): v is number => Number.isInteger(v) && (v as number) > 0))
      return c.json({ error: 'ids は正整数の配列で指定してください' }, 400)
    const results = confirmEntriesBatch(dbOf(c), ids)
    const confirmed = results.filter((r) => r.ok).length
    return c.json({ results, confirmed, failed: results.length - confirmed })
  })

  // 選んだ仕訳の科目・取引先をまとめて変える。直せない仕訳は理由を返し、残りは直す。
  app.post('/entries/bulk-edit', async (c) => {
    const body = (await c.req.json().catch(() => null)) as BulkEditInput | null
    if (!isIds(body?.ids)) return c.json({ error: 'ids（正整数の配列）が必要' }, 400)
    return c.json(bulkEdit(dbOf(c), body!))
  })
  app.post('/entries/bulk-revert', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { logIds?: number[] } | null
    if (!isIds(body?.logIds)) return c.json({ error: 'logIds（正整数の配列）が必要' }, 400)
    return c.json(revertBulkEdit(dbOf(c), body.logIds))
  })

  // 仕訳の一覧・検索。絞り込みは parseEntriesFilter。件数と金額はページではなく絞り込み全体の値を返す。
  app.get('/entries', (c) => {
    const filter = parseEntriesFilter((k) => c.req.query(k))
    const page = withYearOrNull(c, (db, fyId) => listEntriesPage(db, fyId, filter))
    return c.json((page ?? { entries: [], total: 0, amountTotal: 0 }) satisfies EntryListPage)
  })

  // 入力の手本にする過去の仕訳（摘要で探す。年度は問わない）。
  app.get('/entries/recall', (c) => {
    const q = c.req.query('q')?.trim()
    return c.json({ entries: q ? recallEntries(dbOf(c), q, 8) : [] })
  })

  app.get('/entries/:id', (c) => {
    const id = intParam(c)
    if (id == null) return c.json({ error: 'id が不正' }, 400)
    try {
      return c.json({ entry: getEntry(dbOf(c), id) })
    } catch (err) {
      return c.json({ error: (err as Error).message }, 404)
    }
  })

  // 仕訳の編集。確定済みは確定のまま直し、変更前後を監査ログに残す。
  app.put('/entries/:id', async (c) => {
    const id = intParam(c)
    if (id == null) return c.json({ error: 'id が不正' }, 400)
    const body = (await c.req.json().catch(() => null)) as UpdateEntryInput | null
    if (!body || !Array.isArray(body.lines))
      return c.json({ error: 'lines を含む JSON body が必要' }, 400)
    requireStandalone(dbOf(c), id)
    return c.json({ logId: updateEntry(dbOf(c), id, body) })
  })

  // 確定取消（confirmed → draft）。
  app.post('/entries/:id/unconfirm', async (c) => {
    const id = intParam(c)
    if (id == null) return c.json({ error: 'id が不正' }, 400)
    const body = (await c.req.json().catch(() => null)) as {
      note?: string | null
      asImported?: boolean
    } | null
    // 取り込んだ入金を請求書に充てた直後の「元に戻す」は、請求書も入金待ちに戻るので断らない。
    const asImported = body?.asImported === true
    if (!asImported) requireStandalone(dbOf(c), id)
    unconfirmEntry(dbOf(c), id, body?.note ?? null, { asImported })
    return c.json({ ok: true })
  })

  // 仕訳の削除（物理削除・監査ログに原状保持）。
  app.delete('/entries/:id', async (c) => {
    const id = intParam(c)
    if (id == null) return c.json({ error: 'id が不正' }, 400)
    const body = (await c.req.json().catch(() => null)) as { note?: string | null } | null
    requireStandalone(dbOf(c), id)
    deleteEntry(dbOf(c), id, body?.note ?? null)
    return c.json({ ok: true })
  })

  // 訂正・削除の記録。?targetId= なら1つの仕訳のもの、無ければ年度のもの。
  app.get('/audit-logs', (c) => {
    const int = (key: string) =>
      /^\d+$/.test(c.req.query(key) ?? '') ? Number(c.req.query(key)) : undefined
    const targetId = int('targetId')
    if (targetId !== undefined) {
      const logs = listAuditLogs(dbOf(c), targetId)
      return c.json({ logs, total: logs.length } satisfies AuditLogPage)
    }
    const page = withYearOrNull(c, (db, fyId) =>
      auditLogPage(db, fyId, { offset: int('offset'), limit: int('limit') }),
    )
    return c.json((page ?? { logs: [], total: 0 }) satisfies AuditLogPage)
  })

  return app
}
