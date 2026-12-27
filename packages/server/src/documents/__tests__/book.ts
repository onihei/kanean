import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach } from 'vitest'
import type { DocumentInput, DocumentLineInput } from '@kanean/shared'
import { eq } from 'drizzle-orm'
import { DbRouter, type DataDb } from '../../db/router.js'
import { accounts, fiscalYears, journalLines } from '../../db/data/schema.js'
import { updateBusinessSettings } from '../../masters/businessSettings.js'
import { updateTaxProfile } from '../../taxreturn/profile.js'

export const BOOK = '01ARZ3NDEKTSV4RRFFQ69G5FAV'

/** テストごとに新しい帳簿を置く場所を用意する。 */
export function useTempData(): void {
  let dir: string
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-doc-'))
    process.env.DATA_DIR = dir
  })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))
}

/** 発行者を設定した帳簿（2026年度が開いている）。 */
export function openBook(router = new DbRouter()): { db: DataDb; fiscalYearId: number } {
  const db = router.bookDb(BOOK)
  const fy = db
    .insert(fiscalYears)
    .values({ startDate: '2026-01-01', endDate: '2026-12-31', status: 'open', createdAt: 'x' })
    .returning()
    .get()
  updateBusinessSettings(db, {
    businessName: '青葉システムデザイン',
    invoiceRegNo: 'T1234567890123',
    bankAccount: 'みなと銀行 普通 1234567',
  })
  updateTaxProfile(db, fy.id, { taxMethod: 'simplified', taxBusinessCategory: 5 })
  return { db, fiscalYearId: fy.id }
}

export const line = (amount: number, over: Partial<DocumentLineInput> = {}): DocumentLineInput => ({
  description: 'システム保守',
  quantity: 1,
  unitPrice: amount,
  taxRate: 10,
  ...over,
})

export const invoice = (over: Partial<DocumentInput> = {}): DocumentInput => ({
  docType: 'invoice',
  docNo: '2026-001',
  subject: 'システム保守（3月分）',
  issueDate: '2026-03-31',
  dueDate: '2026-04-30',
  revenueRecognitionDate: '2026-03-31',
  lines: [line(100_000)],
  ...over,
})

/** 仕訳の明細を「借方 売掛金 110000」の形で並べる。 */
export function linesOf(db: DataDb, entryId: number): string[] {
  return db
    .select({ side: journalLines.side, name: accounts.name, amount: journalLines.amount })
    .from(journalLines)
    .innerJoin(accounts, eq(journalLines.accountId, accounts.id))
    .where(eq(journalLines.entryId, entryId))
    .orderBy(journalLines.lineNo)
    .all()
    .map((l) => `${l.side === 'debit' ? '借方' : '貸方'} ${l.name} ${l.amount}`)
}
