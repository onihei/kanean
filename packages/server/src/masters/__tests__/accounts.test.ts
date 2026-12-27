import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { DbRouter, type DataDb } from '../../db/router.js'
import { fiscalYears } from '../../db/data/schema.js'
import { createManualEntry } from '../../journal/manualEntry.js'
import { buildBlueReturnStatement } from '../../reports/blueReturnStatement.js'
import {
  createAccount,
  listAccounts,
  listStatementItems,
  setAccountActive,
  updateAccount,
} from '../accounts.js'

let tmp: string
let db: DataDb
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-accounts-'))
  process.env.DATA_DIR = tmp
  db = new DbRouter().bookDb('b_accounts')
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

const byName = (name: string) => listAccounts(db, true).find((a) => a.name === name)!

describe('勘定科目マスタ', () => {
  it('決算書の並び順で返し、標準の科目には読みが付いている', () => {
    const list = listAccounts(db)
    expect(list[0]).toMatchObject({
      name: '現金',
      section: '流動資産',
      searchKey: 'げんきん',
      isSystem: true,
    })
    expect(list.filter((a) => !a.searchKey).map((a) => a.name)).toEqual([])
    expect(list.findIndex((a) => a.name === '売上高')).toBeGreaterThan(
      list.findIndex((a) => a.name === '元入金'),
    )
  })

  it('経費の科目を追加すると、雑費の手前に並び、決算書の空欄の行に科目名で載る', () => {
    const id = createAccount(db, { name: '取材費', searchKey: 'しゅざいひ' })
    const names = listAccounts(db).map((a) => a.name)
    expect(names.indexOf('取材費')).toBe(names.indexOf('雑費') - 1)
    expect(byName('取材費')).toMatchObject({
      id,
      normalBalance: 'debit',
      statementItem: '取材費',
      isSystem: false,
    })

    const fy = db
      .insert(fiscalYears)
      .values({ startDate: '2026-01-01', endDate: '2026-12-31', status: 'open', createdAt: 'x' })
      .returning()
      .all()[0]
    createManualEntry(db, {
      entryDate: '2026-05-01',
      status: 'confirmed',
      lines: [
        { side: 'debit', accountId: id, amount: 5_000 },
        { side: 'credit', accountId: byName('現金').id, amount: 5_000 },
      ],
    })
    expect(
      buildBlueReturnStatement(db, fy.id).pl.expenses.find((b) => b.label === '取材費')?.amount,
    ).toBe(5_000)
  })

  it('決算書の科目を選んで追加すると、残高の向きもその科目に合わせる', () => {
    const sales = listStatementItems(db).find((i) => i.name === '売上（収入）金額')!
    createAccount(db, { name: '保守売上', statementItemId: sales.id })
    expect(byName('保守売上')).toMatchObject({
      normalBalance: 'credit',
      reportType: 'PL',
      statementItem: '売上（収入）金額',
    })
  })

  it('標準の科目は読みと税区分だけ直せる。同じ名前の科目は作れない', () => {
    const { id, statementItemId, defaultTaxCategoryId } = byName('通信費')
    updateAccount(db, id, { name: '通信費', searchKey: 'つうしんひ でんわ', statementItemId })
    expect(byName('通信費')).toMatchObject({ searchKey: 'つうしんひ でんわ', defaultTaxCategoryId })
    expect(() => updateAccount(db, id, { name: '電話代' })).toThrow('標準の勘定科目は')
    expect(() => createAccount(db, { name: '通信費' })).toThrow('もうあります')
  })

  it('決算書の科目を移すと、残高の向きも移した先に合わせる。締めた年度で使った科目は移せない', () => {
    const item = (name: string) => listStatementItems(db).find((i) => i.name === name)!.id
    const id = createAccount(db, { name: '研究用サーバー' })
    updateAccount(db, id, { name: '研究用サーバー', statementItemId: item('借入金') })
    expect(byName('研究用サーバー')).toMatchObject({
      statementItem: '借入金',
      normalBalance: 'credit',
      closedYear: null,
    })
    updateAccount(db, id, { name: '研究用サーバー', statementItemId: item('消耗品費') })
    expect(byName('研究用サーバー').normalBalance).toBe('debit')

    const year = (y: number) =>
      db
        .insert(fiscalYears)
        .values({ startDate: `${y}-01-01`, endDate: `${y}-12-31`, status: 'open', createdAt: 'x' })
        .returning()
        .get().id
    const closed = year(2025)
    createManualEntry(db, {
      entryDate: '2025-05-01',
      status: 'confirmed',
      lines: [
        { side: 'debit', accountId: id, amount: 5_000 },
        { side: 'credit', accountId: byName('現金').id, amount: 5_000 },
      ],
    })
    db.update(fiscalYears).set({ status: 'closed' }).where(eq(fiscalYears.id, closed)).run()
    year(2026)
    expect(byName('研究用サーバー').closedYear).toBe(2025)
    expect(() =>
      updateAccount(db, id, { name: '研究用サーバー', statementItemId: item('工具器具備品') }),
    ).toThrow('締めた2025年度で使っている')
    updateAccount(db, id, { name: 'サーバー代', statementItemId: item('消耗品費') })
    expect(byName('サーバー代').statementItem).toBe('消耗品費')
  })

  it('無効にした科目は既定の一覧から下がり、戻せる', () => {
    const { id } = byName('船舶')
    setAccountActive(db, id, false)
    expect(listAccounts(db).some((a) => a.id === id)).toBe(false)
    expect(byName('船舶').isActive).toBe(false)
    setAccountActive(db, id, true)
    expect(listAccounts(db).some((a) => a.id === id)).toBe(true)
  })
})
