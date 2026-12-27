import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { and, asc, eq } from 'drizzle-orm'
import { afterEach, beforeEach } from 'vitest'
import type { FixedAssetInput } from '@kanean/shared'
import { seedDataPlane } from '../../db/data/seed.js'
import {
  accounts,
  businessSettings,
  fiscalYears,
  journalEntries,
  journalLines,
  taxCategories,
} from '../../db/data/schema.js'
import { requireAccountIdByName } from '../../db/lookups.js'
import { DbRouter, type DataDb } from '../../db/router.js'
import { createManualEntry } from '../../journal/manualEntry.js'

/** 固定資産のテストで使う帳簿。呼ぶたびに新しい帳簿（u_assets_1, u_assets_2 …）を作り、テストが終わったら捨てる。 */
export function useBook(): (...years: number[]) => DataDb {
  let dir: string
  let count = 0
  beforeEach(() => {
    count = 0
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-assets-'))
    process.env.DATA_DIR = dir
  })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))
  return (...years) => {
    const db = new DbRouter().bookDb(`u_assets_${++count}`)
    seedDataPlane(db)
    for (const year of years) addYear(db, year)
    return db
  }
}

export const addYear = (db: DataDb, year: number): number =>
  db
    .insert(fiscalYears)
    .values({
      startDate: `${year}-01-01`,
      endDate: `${year}-12-31`,
      status: 'open',
      createdAt: 'x',
    })
    .returning()
    .all()[0].id

export const yearId = (db: DataDb, year: number): number =>
  db
    .select()
    .from(fiscalYears)
    .where(eq(fiscalYears.startDate, `${year}-01-01`))
    .all()[0].id

export const closeYear = (db: DataDb, year: number): void =>
  void db
    .update(fiscalYears)
    .set({ status: 'closed' })
    .where(eq(fiscalYears.id, yearId(db, year)))
    .run()

export const useDirectMethod = (db: DataDb): void =>
  void db
    .insert(businessSettings)
    .values({ depreciationRecordMethod: 'direct', createdAt: 'x', updatedAt: 'x' })
    .run()

/** 台帳に入れる資産。書いていない項目は、2024年1月に買った100万円の備品（定額法5年・事業100%）。 */
export const asset = (
  db: DataDb,
  over: Partial<FixedAssetInput> & { account?: string } = {},
): FixedAssetInput => {
  const { account = '工具器具備品', ...input } = over
  return {
    name: '備品',
    accountId: requireAccountIdByName(db, account),
    acquisitionCost: 1_000_000,
    acquiredDate: '2024-01-01',
    depreciationMethod: 'straight_line',
    usefulLife: 5,
    ...input,
  }
}

/** depreciation-spec §2.5 の マツダ2（中古2年・2021年8月から・事業50%）。 */
export const mazda = (db: DataDb): FixedAssetInput =>
  asset(db, {
    name: 'マツダ2',
    account: '車両運搬具',
    acquisitionCost: 1_508_300,
    acquiredDate: '2021-08-10',
    usefulLife: 2,
    businessUseRatio: 50,
  })

/** 仕訳を「借 科目 金額」の形で並べる。税区分があれば付ける。 */
export function entriesBy(
  db: DataDb,
  source: string,
): { date: string; description: string | null; lines: string[] }[] {
  const entries = db
    .select()
    .from(journalEntries)
    .where(eq(journalEntries.source, source))
    .orderBy(asc(journalEntries.entryDate), asc(journalEntries.id))
    .all()
  return entries.map((e) => ({
    date: e.entryDate,
    description: e.description,
    lines: db
      .select({
        side: journalLines.side,
        account: accounts.name,
        amount: journalLines.amount,
        tax: taxCategories.code,
        taxAmount: journalLines.taxAmount,
      })
      .from(journalLines)
      .innerJoin(accounts, eq(journalLines.accountId, accounts.id))
      .leftJoin(taxCategories, eq(journalLines.taxCategoryId, taxCategories.id))
      .where(and(eq(journalLines.entryId, e.id)))
      .orderBy(asc(journalLines.lineNo))
      .all()
      .map((l) =>
        [
          l.side === 'debit' ? '借' : '貸',
          l.account,
          l.amount,
          ...(l.taxAmount === null ? [] : [`${l.tax}(${l.taxAmount})`]),
        ].join(' '),
      ),
  }))
}

/** 購入の仕訳（普通預金から）。 */
export const buy = (
  db: DataDb,
  date: string,
  account: string,
  amount: number,
  description = '購入',
): number =>
  createManualEntry(db, {
    entryDate: date,
    description,
    lines: [
      { side: 'debit', accountId: requireAccountIdByName(db, account), amount },
      { side: 'credit', accountId: requireAccountIdByName(db, '普通預金'), amount },
    ],
  })
