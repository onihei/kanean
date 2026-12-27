import { and, asc, desc, eq, sql } from 'drizzle-orm'
import type { Account, AccountInput, StatementItemView } from '@kanean/shared'
import { getByIdOrThrow, setActiveById, trimToNull } from '../db/crudHelpers.js'
import type { DataDb } from '../db/router.js'
import {
  accountCategories,
  accounts,
  fiscalYears,
  journalEntries,
  journalLines,
  openingBalances,
  statementItems,
  taxCategories,
} from '../db/data/schema.js'

/**
 * 勘定科目マスタ。標準の科目は帳票・申告の計算が名前で参照するので、名前と集計先を変えられない
 * （読みと既定の税区分だけ直せる）。使わない科目は無効にして、入力の候補から下げる。
 */

const EXPENSE = '経費'
const MISC_EXPENSE = '雑費'

/** 科目 id → その科目を使っている、締めた年度（いちばん新しいもの）の西暦。仕訳か開始残高があれば、使っている。 */
function closedYears(db: DataDb): Map<number, number> {
  const closed = eq(fiscalYears.status, 'closed')
  const booked = db
    .selectDistinct({ accountId: journalLines.accountId, startDate: fiscalYears.startDate })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
    .innerJoin(fiscalYears, eq(journalEntries.fiscalYearId, fiscalYears.id))
    .where(closed)
    .all()
  const opened = db
    .selectDistinct({ accountId: openingBalances.accountId, startDate: fiscalYears.startDate })
    .from(openingBalances)
    .innerJoin(fiscalYears, eq(openingBalances.fiscalYearId, fiscalYears.id))
    .where(closed)
    .all()
  return new Map(
    [...booked, ...opened]
      .sort((a, b) => a.startDate.localeCompare(b.startDate))
      .map((r) => [r.accountId, Number(r.startDate.slice(0, 4))]),
  )
}

/** 勘定科目の一覧（決算書の並び順）。既定は有効な科目だけ。 */
export function listAccounts(db: DataDb, includeInactive = false): Account[] {
  const lastClosed = closedYears(db)
  return db
    .select({
      id: accounts.id,
      name: accounts.name,
      searchKey: accounts.searchKey,
      normalBalance: accounts.normalBalance,
      category: accountCategories.name,
      section: accountCategories.section,
      reportType: accountCategories.reportType,
      statementItemId: accounts.statementItemId,
      statementItem: statementItems.name,
      defaultTaxCategoryId: accounts.defaultTaxCategoryId,
      isSystem: accounts.isSystem,
      isActive: accounts.isActive,
      usedCount: sql<number>`(select count(*) from ${journalLines} where ${journalLines.accountId} = ${accounts.id})`,
    })
    .from(accounts)
    .innerJoin(statementItems, eq(accounts.statementItemId, statementItems.id))
    .innerJoin(accountCategories, eq(statementItems.categoryId, accountCategories.id))
    .where(includeInactive ? undefined : eq(accounts.isActive, true))
    .orderBy(
      asc(accountCategories.sortOrder),
      asc(statementItems.sortOrder),
      asc(statementItems.id),
      asc(accounts.sortOrder),
      asc(accounts.id),
    )
    .all()
    .map((a) => ({ ...a, closedYear: lastClosed.get(a.id) ?? null }))
}

/** 決算書の科目（勘定科目の集計先）。 */
export function listStatementItems(db: DataDb): StatementItemView[] {
  return db
    .select({
      id: statementItems.id,
      name: statementItems.name,
      category: accountCategories.name,
      reportType: accountCategories.reportType,
    })
    .from(statementItems)
    .innerJoin(accountCategories, eq(statementItems.categoryId, accountCategories.id))
    .orderBy(
      asc(accountCategories.sortOrder),
      asc(statementItems.sortOrder),
      asc(statementItems.id),
    )
    .all()
}

/** 科目名の重複を断る（名前で科目を選ぶ画面・CSV で見分けられなくなるため）。 */
function assertNameFree(db: DataDb, name: string, exceptId?: number): void {
  const hit = db
    .select({ id: accounts.id, isActive: accounts.isActive })
    .from(accounts)
    .where(eq(accounts.name, name))
    .all()
  const same = hit.find((a) => a.id !== exceptId)
  if (same?.isActive) throw new Error(`勘定科目「${name}」は、もうあります`)
  if (same) throw new Error(`使わないことにした科目に「${name}」があります。また使うように戻せます`)
}

function requireTaxCategory(db: DataDb, id: number | null | undefined): number | null {
  if (id == null) return null
  return getByIdOrThrow(db, taxCategories, id, '税区分').id
}

/** 経費の空欄の行に載せる決算書の科目を作る（雑費の手前に並べる）。 */
function createExpenseItem(db: DataDb, name: string): number {
  const category = db
    .select()
    .from(accountCategories)
    .where(and(eq(accountCategories.name, EXPENSE), eq(accountCategories.reportType, 'PL')))
    .all()[0]
  if (!category) throw new Error('経費の分類が見つかりません')
  const misc = db
    .select({ sortOrder: statementItems.sortOrder })
    .from(statementItems)
    .where(and(eq(statementItems.categoryId, category.id), eq(statementItems.name, MISC_EXPENSE)))
    .all()[0]
  return db
    .insert(statementItems)
    .values({
      categoryId: category.id,
      name,
      sortOrder: misc ? misc.sortOrder - 1 : category.sortOrder,
    })
    .returning()
    .all()[0].id
}

/** 残高の向き（借方・貸方）。同じ決算書の科目に入る、標準の科目に合わせる。 */
function normalBalanceOf(db: DataDb, statementItemId: number): string {
  const item = getByIdOrThrow(db, statementItems, statementItemId, '決算書の科目')
  const sibling = db
    .select({ normalBalance: accounts.normalBalance })
    .from(accounts)
    .where(eq(accounts.statementItemId, item.id))
    .orderBy(desc(accounts.isSystem), asc(accounts.sortOrder))
    .all()[0]
  return sibling?.normalBalance ?? 'debit'
}

export function createAccount(db: DataDb, input: AccountInput): number {
  const name = input.name.trim()
  if (!name) throw new Error('科目名は必須です')
  assertNameFree(db, name)
  const now = new Date().toISOString()
  const statementItemId = input.statementItemId ?? createExpenseItem(db, name)
  const [{ next }] = db
    .select({ next: sql<number>`coalesce(max(${accounts.sortOrder}), 0) + 1` })
    .from(accounts)
    .all()
  return db
    .insert(accounts)
    .values({
      statementItemId,
      name,
      searchKey: trimToNull(input.searchKey),
      defaultTaxCategoryId: requireTaxCategory(db, input.defaultTaxCategoryId),
      normalBalance: normalBalanceOf(db, statementItemId),
      sortOrder: next,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .all()[0].id
}

export function updateAccount(db: DataDb, id: number, input: AccountInput): void {
  const account = getByIdOrThrow(db, accounts, id, '勘定科目')
  const name = input.name.trim()
  const renamed = name !== account.name
  const moved = input.statementItemId != null && input.statementItemId !== account.statementItemId
  if (!name) throw new Error('科目名は必須です')
  if (account.isSystem && (renamed || moved))
    throw new Error('標準の勘定科目は、名前と決算書の科目を変更できません')
  if (renamed) assertNameFree(db, name, id)
  if (moved) {
    const year = closedYears(db).get(id)
    if (year)
      throw new Error(
        `「${account.name}」は締めた${year}年度で使っているので、決算書の科目を変えられません。新しい科目を作って、これからの仕訳に使ってください`,
      )
  }
  db.update(accounts)
    .set({
      name,
      ...(moved && {
        statementItemId: input.statementItemId!,
        normalBalance: normalBalanceOf(db, input.statementItemId!),
      }),
      searchKey: input.searchKey === undefined ? account.searchKey : trimToNull(input.searchKey),
      defaultTaxCategoryId:
        input.defaultTaxCategoryId === undefined
          ? account.defaultTaxCategoryId
          : requireTaxCategory(db, input.defaultTaxCategoryId),
      updatedAt: new Date().toISOString(),
    })
    .where(eq(accounts.id, id))
    .run()
}

export function setAccountActive(db: DataDb, id: number, isActive: boolean): void {
  setActiveById(db, accounts, id, isActive, '勘定科目', { touchUpdatedAt: true })
}
