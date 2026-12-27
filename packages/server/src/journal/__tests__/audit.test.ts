import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { accounts, counterparties, fiscalYears } from '../../db/data/schema.js'
import { seedDataPlane } from '../../db/data/seed.js'
import { DbRouter, type DataDb } from '../../db/router.js'
import { postStock } from '../../closing/stock.js'
import { auditLogPage } from '../audit.js'
import { deleteEntry, listEntriesPage, unconfirmEntry, updateEntry } from '../entries.js'
import { createManualEntry } from '../manualEntry.js'

let tmp: string
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-audit-'))
  process.env.DATA_DIR = tmp
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

function setup(): { db: DataDb; y2025: number; y2026: number } {
  const db = new DbRouter().bookDb('audit')
  seedDataPlane(db)
  const year = (y: number) =>
    db
      .insert(fiscalYears)
      .values({ startDate: `${y}-01-01`, endDate: `${y}-12-31`, status: 'open', createdAt: 'x' })
      .returning()
      .get().id
  return { db, y2025: year(2025), y2026: year(2026) }
}
const accountId = (db: DataDb, name: string): number =>
  db.select().from(accounts).where(eq(accounts.name, name)).get()!.id
const linesOf = (db: DataDb, amount: number, counterpartyId: number | null = null) => [
  { side: 'debit' as const, accountId: accountId(db, '普通預金'), amount, counterpartyId },
  { side: 'credit' as const, accountId: accountId(db, '売上高'), amount },
]

describe('訂正・削除の記録（auditLogPage）', () => {
  it('年度の記録を新しい順に、1ページずつ返す。消した仕訳も、消す前の内容で残る', () => {
    const { db, y2025, y2026 } = setup()
    const kept = createManualEntry(db, {
      entryDate: '2026-03-01',
      description: '売上A',
      lines: linesOf(db, 1_000),
    })
    const gone = createManualEntry(db, {
      entryDate: '2026-03-02',
      description: '売上B',
      lines: linesOf(db, 2_000),
    })
    updateEntry(db, kept, {
      entryDate: '2026-03-01',
      description: '売上A',
      lines: linesOf(db, 1_500),
      note: '金額の誤り',
    })
    unconfirmEntry(db, kept)
    deleteEntry(db, gone, '二重')

    const page = auditLogPage(db, y2026, { limit: 2 })
    expect(page.total).toBe(3)
    expect(page.logs).toMatchObject([
      {
        targetId: gone,
        action: 'delete',
        note: '二重',
        before: { entry: { description: '売上B' }, lines: [{ amount: 2_000 }, { amount: 2_000 }] },
        after: null,
      },
      { targetId: kept, action: 'unconfirm' },
    ])
    expect(auditLogPage(db, y2026, { offset: 2, limit: 2 }).logs).toMatchObject([
      {
        action: 'update',
        note: '金額の誤り',
        before: { lines: [{ amount: 1_000 }, {}] },
        after: { lines: [{ amount: 1_500 }, {}] },
      },
    ])
    expect(auditLogPage(db, y2025, {})).toEqual({ logs: [], total: 0 })
  })

  it('日付を直して年度をまたいだ仕訳は、どちらの年度にも出る', () => {
    const { db, y2025, y2026 } = setup()
    const id = createManualEntry(db, { entryDate: '2026-01-05', lines: linesOf(db, 1_000) })
    updateEntry(db, id, { entryDate: '2025-12-28', lines: linesOf(db, 1_000) })
    expect([y2025, y2026].map((y) => auditLogPage(db, y, {}).total)).toEqual([1, 1])
  })

  it('決算の仕訳を入れ直すと、前の仕訳を消した記録が残る', () => {
    const { db, y2026 } = setup()
    const goods = accountId(db, '商品')
    postStock(db, y2026, [{ accountId: goods, amount: 50_000 }])
    expect(auditLogPage(db, y2026, {}).total).toBe(0)
    postStock(db, y2026, [{ accountId: goods, amount: 60_000 }])
    expect(auditLogPage(db, y2026, {}).logs).toMatchObject([
      {
        action: 'delete',
        note: '決算の仕訳を入れ直したため',
        before: { lines: [{ amount: 50_000 }, { amount: 50_000 }] },
      },
    ])
  })
})

describe('取引先の無い仕訳を探す', () => {
  it('どの明細にも取引先が無いものだけを返す', () => {
    const { db, y2026 } = setup()
    const { id } = db
      .insert(counterparties)
      .values({ name: '架空商店', createdAt: 'x', updatedAt: 'x' })
      .returning()
      .get()
    createManualEntry(db, {
      entryDate: '2026-03-01',
      description: 'あり',
      lines: linesOf(db, 1_000, id),
    })
    createManualEntry(db, {
      entryDate: '2026-03-02',
      description: 'なし',
      lines: linesOf(db, 2_000),
    })
    expect(
      listEntriesPage(db, y2026, { counterpartyId: 'none' }).entries.map((e) => e.description),
    ).toEqual(['なし'])
    expect(
      listEntriesPage(db, y2026, { counterpartyId: id }).entries.map((e) => e.description),
    ).toEqual(['あり'])
  })
})
