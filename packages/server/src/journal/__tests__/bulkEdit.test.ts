import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { and, eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { accounts, fiscalYears, subAccounts, taxCategories } from '../../db/data/schema.js'
import { seedDataPlane } from '../../db/data/seed.js'
import { DbRouter, type DataDb } from '../../db/router.js'
import { postStock } from '../../closing/stock.js'
import { createCounterparty } from '../../masters/counterparties.js'
import { createDepartment } from '../../masters/departments.js'
import { listAuditLogs } from '../audit.js'
import { bulkEdit, revertBulkEdit } from '../bulkEdit.js'
import { getEntry, updateEntry } from '../entries.js'
import { createManualEntry } from '../manualEntry.js'

let tmp: string
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-bulk-'))
  process.env.DATA_DIR = tmp
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

function setup(): { db: DataDb; fyId: number } {
  const db = new DbRouter().bookDb('bulk')
  seedDataPlane(db)
  const fyId = db
    .insert(fiscalYears)
    .values({ startDate: '2026-01-01', endDate: '2026-12-31', status: 'open', createdAt: 'x' })
    .returning()
    .get().id
  return { db, fyId }
}
const accountId = (db: DataDb, name: string): number =>
  db.select().from(accounts).where(eq(accounts.name, name)).get()!.id
const pick = (db: DataDb, name: string, sub?: string) => {
  const id = accountId(db, name)
  return {
    accountId: id,
    subAccountId: sub
      ? db
          .select()
          .from(subAccounts)
          .where(and(eq(subAccounts.accountId, id), eq(subAccounts.name, sub)))
          .get()!.id
      : null,
  }
}
const taxId = (db: DataDb, code: string): number =>
  db.select().from(taxCategories).where(eq(taxCategories.code, code)).get()!.id
const spend = (db: DataDb, name: string, amount: number, taxCategoryId?: number): number =>
  createManualEntry(db, {
    entryDate: '2026-05-10',
    description: `${name} ${amount}`,
    lines: [
      { side: 'debit', accountId: accountId(db, name), amount, taxCategoryId },
      { side: 'credit', accountId: accountId(db, '普通預金'), amount },
    ],
  })
const debit = (db: DataDb, id: number) => getEntry(db, id).lines.find((l) => l.side === 'debit')!

describe('仕訳をまとめて直す', () => {
  it('選んだ科目の行だけを、別の科目にする。既定の税区分は新しい科目のものに、選んだ税区分はそのままにする', () => {
    const { db } = setup()
    const usual = spend(db, '消耗品費', 11_000)
    const chosen = spend(db, '消耗品費', 1_080, taxId(db, 'PUR_8'))
    const other = spend(db, '会議費', 550)
    const { logIds, skipped } = bulkEdit(db, {
      ids: [usual, chosen, other],
      account: { from: pick(db, '消耗品費'), to: pick(db, '租税公課') },
      note: '科目の誤り',
    })

    expect(skipped).toEqual([])
    expect(logIds).toHaveLength(2)
    expect(debit(db, usual)).toMatchObject({
      accountName: '租税公課',
      taxCategoryLabel: '対象外',
      taxAmount: null,
    })
    expect(debit(db, chosen)).toMatchObject({
      accountName: '租税公課',
      taxCategoryId: taxId(db, 'PUR_8'),
      taxAmount: 80,
    })
    expect(debit(db, other).accountName).toBe('会議費')
    expect(listAuditLogs(db, usual)).toMatchObject([{ action: 'update', note: '科目の誤り' }])
  })

  it('税区分だけを、まとめて変える。税額は計算し直し、ほかの税区分の行は変えない', () => {
    const { db } = setup()
    const lunch = spend(db, '会議費', 1_080)
    const other = spend(db, '会議費', 1_080, taxId(db, 'OUT'))
    const { logIds, skipped } = bulkEdit(db, {
      ids: [lunch, other],
      tax: { from: taxId(db, 'PUR_10'), to: taxId(db, 'PUR_8') },
    })
    expect(skipped).toEqual([])
    expect(logIds).toHaveLength(1)
    expect(debit(db, lunch)).toMatchObject({
      accountName: '会議費',
      taxCategoryId: taxId(db, 'PUR_8'),
      taxAmount: 80,
    })
    expect(debit(db, other)).toMatchObject({ taxCategoryId: taxId(db, 'OUT') })
    revertBulkEdit(db, logIds)
    expect(debit(db, lunch)).toMatchObject({ taxCategoryId: taxId(db, 'PUR_10'), taxAmount: 98 })
  })

  it('取引先は、すべての行に付ける。もう付いている仕訳は変えない', () => {
    const { db } = setup()
    const cp = createCounterparty(db, { name: '架空商店' })
    const id = spend(db, '消耗品費', 11_000)
    expect(bulkEdit(db, { ids: [id], counterpartyId: cp }).logIds).toHaveLength(1)
    expect(getEntry(db, id).lines.map((l) => l.counterpartyName)).toEqual(['架空商店', '架空商店'])
    expect(bulkEdit(db, { ids: [id], counterpartyId: cp })).toEqual({ logIds: [], skipped: [] })
    bulkEdit(db, { ids: [id], counterpartyId: null })
    expect(getEntry(db, id).lines.map((l) => l.counterpartyId)).toEqual([null, null])
  })

  it('部門も、すべての行に付けて、外せる', () => {
    const { db } = setup()
    const shop = createDepartment(db, '店舗')
    const id = spend(db, '消耗品費', 11_000)
    const { logIds } = bulkEdit(db, { ids: [id], departmentId: shop })
    expect(getEntry(db, id).lines.map((l) => l.departmentName)).toEqual(['店舗', '店舗'])
    expect(bulkEdit(db, { ids: [id], departmentId: shop }).logIds).toEqual([])
    revertBulkEdit(db, logIds)
    expect(getEntry(db, id).lines.map((l) => l.departmentId)).toEqual([null, null])
  })

  it('直せない仕訳は理由を返し、残りは直す', () => {
    const { db, fyId } = setup()
    const goods = accountId(db, '商品')
    postStock(db, fyId, [{ accountId: goods, amount: 50_000 }])
    const stock = db.query.journalEntries
      .findFirst({ where: (e, { eq: is }) => is(e.source, 'stock') })
      .sync()!.id
    const id = spend(db, '消耗品費', 11_000)
    const { logIds, skipped } = bulkEdit(db, {
      ids: [stock, id],
      account: { from: pick(db, '消耗品費'), to: pick(db, '会議費') },
    })
    expect(logIds).toHaveLength(1)
    expect(skipped).toEqual([{ entryId: stock, reason: expect.stringContaining('決算整理の画面') }])
    expect(() => bulkEdit(db, { ids: [id] })).toThrow('変える内容を選んでください')
  })

  it('元に戻せる。そのあとでまた直した仕訳は、戻さない', () => {
    const { db } = setup()
    const [a, b] = [spend(db, '消耗品費', 11_000), spend(db, '消耗品費', 22_000)]
    const { logIds } = bulkEdit(db, {
      ids: [a, b],
      account: { from: pick(db, '消耗品費'), to: pick(db, '会議費') },
    })
    updateEntry(db, b, { entryDate: '2026-05-11', lines: getEntry(db, b).lines })

    const back = revertBulkEdit(db, logIds)
    expect(back.logIds).toHaveLength(1)
    expect(back.skipped).toEqual([{ entryId: b, reason: '直したあとに、また変わっています' }])
    expect(debit(db, a)).toMatchObject({ accountName: '消耗品費', taxAmount: 1_000 })
    expect(debit(db, b).accountName).toBe('会議費')
  })
})
