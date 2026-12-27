import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { PDFDocument } from 'pdf-lib'
import { DbRouter, type DataDb } from '../../db/router.js'
import { seedDataPlane } from '../../db/data/seed.js'
import {
  fiscalYears,
  journalEntries,
  journalLines,
  accounts,
  businessSettings,
  subAccounts,
  counterparties,
  taxReturnInputs,
} from '../../db/data/schema.js'
import { renderKakuteiForm } from '../kakuteiForm.js'

let tmp: string
const USER = 'u_kakutei_form'

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-kakutei-'))
  process.env.DATA_DIR = tmp
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

function accId(db: DataDb, name: string): number {
  return db.select().from(accounts).where(eq(accounts.name, name)).all()[0].id
}

function setup(year = 2026) {
  const db = new DbRouter().bookDb(USER)
  seedDataPlane(db)
  const now = '2026-01-01T00:00:00Z'
  db.insert(businessSettings)
    .values({ businessName: '山田商店', ownerName: '山田太郎', createdAt: now, updatedAt: now })
    .run()
  db.insert(fiscalYears)
    .values({
      startDate: `${year}-01-01`,
      endDate: `${year}-12-31`,
      status: 'open',
      createdAt: now,
    })
    .run()
  const fy = db.select().from(fiscalYears).all()[0]
  const add = (
    lines: {
      account: string
      side: 'debit' | 'credit'
      amount: number
      sub?: number
      cp?: number
    }[],
  ) => {
    const e = db
      .insert(journalEntries)
      .values({
        fiscalYearId: fy.id,
        entryDate: `${year}-06-01`,
        description: null,
        source: 'manual',
        status: 'confirmed',
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .all()[0]
    lines.forEach((l, i) =>
      db
        .insert(journalLines)
        .values({
          entryId: e.id,
          lineNo: i + 1,
          side: l.side,
          accountId: accId(db, l.account),
          subAccountId: l.sub ?? null,
          counterpartyId: l.cp ?? null,
          amount: l.amount,
        })
        .run(),
    )
  }
  add([
    { account: '普通預金', side: 'debit', amount: 5_000_000 },
    { account: '売上高', side: 'credit', amount: 5_000_000 },
  ])
  add([
    { account: '水道光熱費', side: 'debit', amount: 200_000 },
    { account: '普通預金', side: 'credit', amount: 200_000 },
  ])
  // 源泉あり売上（第二表 所得の内訳を描画させる）
  const cp = db
    .insert(counterparties)
    .values({ name: '株式会社クライアントA', createdAt: now, updatedAt: now })
    .returning()
    .all()[0].id
  const existing = db
    .select()
    .from(subAccounts)
    .where(eq(subAccounts.accountId, accId(db, '事業主貸')))
    .all()
    .find((s) => s.name === '源泉所得税')
  const whSub =
    existing?.id ??
    db
      .insert(subAccounts)
      .values({
        accountId: accId(db, '事業主貸'),
        name: '源泉所得税',
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .all()[0].id
  add([
    { account: '普通預金', side: 'debit', amount: 897_900 },
    { account: '事業主貸', side: 'debit', amount: 102_100, sub: whSub, cp },
    { account: '売上高', side: 'credit', amount: 1_000_000, cp },
  ])
  db.insert(taxReturnInputs)
    .values({
      fiscalYearId: fy.id,
      socialInsurance: 600_000,
      lifeInsurance: 80_000,
      dependents: 380_000,
      createdAt: now,
      updatedAt: now,
    })
    .run()
  return { db, fyId: fy.id }
}

describe('renderKakuteiForm（確定申告書の官製様式）', () => {
  it.each([2025, 2026])('%i年分の様式2ページに記入できる', async (year) => {
    const { db, fyId } = setup(year)
    const doc = await PDFDocument.load(await renderKakuteiForm(db, fyId))
    expect(doc.getPageCount()).toBe(2)
  })

  it('様式を持たない年分は、理由を伝えて止める', async () => {
    const { db, fyId } = setup(2024)
    await expect(renderKakuteiForm(db, fyId)).rejects.toThrow(
      '令和6年分の確定申告書の様式には対応していません',
    )
  })

  it('事業者設定・仕訳が無くても白紙の様式を返す', async () => {
    const db = new DbRouter().bookDb('u_kakutei_empty')
    seedDataPlane(db)
    const now = '2026-01-01T00:00:00Z'
    db.insert(fiscalYears)
      .values({ startDate: '2026-01-01', endDate: '2026-12-31', status: 'open', createdAt: now })
      .run()
    const fy = db.select().from(fiscalYears).all()[0]
    const doc = await PDFDocument.load(await renderKakuteiForm(db, fy.id))
    expect(doc.getPageCount()).toBe(2)
  })
})
