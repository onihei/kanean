import { PARTNER_ACCOUNTS, type SubAccountInput, type SubAccount } from '@kanean/shared'
export type { SubAccountInput }
import { getByIdOrThrow, setActiveById } from '../db/crudHelpers.js'
import { requireAccountIdByName } from '../db/lookups.js'
import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import type { DataDb } from '../db/router.js'
import { accounts, counterparties, subAccounts, taxCategories } from '../db/data/schema.js'

/**
 * 補助科目マスタ CRUD（data-model §2.3.4 / roadmap Phase1）。
 * 勘定科目の下に属し、補助元帳（Phase 2）の集計軸になる。
 * - default_tax_category_id: 明細の税区分既定（lineTax の解決順 補助>科目）。
 * - counterparty_id: 取引先補助科目（売掛/買掛の取引先別管理）。
 * - 親勘定（account_id）は作成後に変更しない（既存明細の belongs-to を壊さないため）。
 * - 削除は論理削除（is_active=false。D-8）。
 */

export type SubAccountRow = typeof subAccounts.$inferSelect

export type SubAccountPatch = Partial<Omit<SubAccountInput, 'accountId'>>

/** 参照（勘定科目・税区分・取引先）の存在を検証する。 */
function validateRefs(
  db: DataDb,
  accountId: number,
  defaultTaxCategoryId?: number | null,
  counterpartyId?: number | null,
): void {
  const acc = db
    .select({ id: accounts.id })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .all()[0]
  if (!acc) throw new Error(`勘定科目 ${accountId} が見つかりません`)
  if (defaultTaxCategoryId != null) {
    const tc = db
      .select({ id: taxCategories.id })
      .from(taxCategories)
      .where(eq(taxCategories.id, defaultTaxCategoryId))
      .all()[0]
    if (!tc) throw new Error(`税区分 ${defaultTaxCategoryId} が見つかりません`)
  }
  if (counterpartyId != null) {
    const cp = db
      .select({ id: counterparties.id })
      .from(counterparties)
      .where(eq(counterparties.id, counterpartyId))
      .all()[0]
    if (!cp) throw new Error(`取引先 ${counterpartyId} が見つかりません`)
  }
}

export interface ListSubAccountsOptions {
  accountId?: number
  includeInactive?: boolean
}

/** 補助科目一覧。accountId 指定でその勘定配下のみ。既定は有効のみ。 */
export function listSubAccounts(db: DataDb, opts: ListSubAccountsOptions = {}): SubAccount[] {
  const conds = []
  if (opts.accountId != null) conds.push(eq(subAccounts.accountId, opts.accountId))
  if (!opts.includeInactive) conds.push(eq(subAccounts.isActive, true))
  const base = db.select().from(subAccounts)
  const rows = (conds.length ? base.where(and(...conds)) : base)
    .orderBy(asc(subAccounts.accountId), asc(subAccounts.sortOrder), asc(subAccounts.id))
    .all()
  return rows
}

export function getSubAccount(db: DataDb, id: number): SubAccountRow {
  return getByIdOrThrow(db, subAccounts, id, '補助科目')
}

/** 同一勘定で同じ取引先に紐づく補助科目（有効/無効問わず）。重複防止・get-or-create の判定に使う。 */
export function findCounterpartySubAccount(
  db: DataDb,
  accountId: number,
  counterpartyId: number,
): number | undefined {
  return db
    .select({ id: subAccounts.id })
    .from(subAccounts)
    .where(
      and(eq(subAccounts.accountId, accountId), eq(subAccounts.counterpartyId, counterpartyId)),
    )
    .all()[0]?.id
}

export function createSubAccount(db: DataDb, input: SubAccountInput): number {
  const name = (input.name ?? '').trim()
  if (!name) throw new Error('補助科目名は必須です')
  validateRefs(db, input.accountId, input.defaultTaxCategoryId, input.counterpartyId)
  // 同一(勘定, 取引先)の補助科目は二重作成しない（請求書起票/開始残高の自動作成と手動作成で残高が割れるのを防ぐ）。
  if (
    input.counterpartyId != null &&
    findCounterpartySubAccount(db, input.accountId, input.counterpartyId) != null
  ) {
    throw new Error('この勘定科目には、同じ取引先の補助科目がもうあります')
  }
  if (
    input.counterpartyId == null &&
    db
      .select()
      .from(subAccounts)
      .where(and(eq(subAccounts.accountId, input.accountId), eq(subAccounts.name, name)))
      .all().length > 0
  ) {
    throw new Error(`この勘定科目には、補助科目「${name}」がもうあります`)
  }

  // 同一勘定の末尾へ。sort_order は現状の最大+1。
  const [{ next }] = db
    .select({ next: sql<number>`coalesce(max(${subAccounts.sortOrder}), -1) + 1` })
    .from(subAccounts)
    .where(eq(subAccounts.accountId, input.accountId))
    .all()
  const now = new Date().toISOString()
  return db
    .insert(subAccounts)
    .values({
      accountId: input.accountId,
      name,
      defaultTaxCategoryId: input.defaultTaxCategoryId ?? null,
      counterpartyId: input.counterpartyId ?? null,
      isActive: true,
      sortOrder: next,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .all()[0].id
}

/**
 * 取引先別の補助科目を取得（無ければ取引先名で作成）。売掛/買掛の取引先別管理を
 * 請求書起票・開始残高の両経路で共用し、同一(勘定, 取引先)の補助科目が二重作成されないことを保証する。
 */
export function getOrCreateCounterpartySubAccount(
  db: DataDb,
  accountId: number,
  counterpartyId: number,
): number {
  const existing = findCounterpartySubAccount(db, accountId, counterpartyId)
  if (existing != null) return existing
  const cp = db
    .select({ name: counterparties.name })
    .from(counterparties)
    .where(eq(counterparties.id, counterpartyId))
    .all()[0]
  if (!cp) throw new Error(`取引先 ${counterpartyId} が見つかりません`)
  return createSubAccount(db, { accountId, name: cp.name, counterpartyId })
}

/** 取引先を付けた売掛金などの行を、その取引先の補助科目に入れる。相手ごとの残高と、入金の突き合わせに要る。 */
export function placeByPartner<
  L extends { accountId: number; subAccountId?: number | null; counterpartyId?: number | null },
>(db: DataDb, lines: readonly L[]): L[] {
  const kept = new Set(
    db
      .select({ id: accounts.id })
      .from(accounts)
      .where(inArray(accounts.name, [...PARTNER_ACCOUNTS]))
      .all()
      .map((a) => a.id),
  )
  return lines.map((l) =>
    l.subAccountId == null && l.counterpartyId != null && kept.has(l.accountId)
      ? { ...l, subAccountId: getOrCreateCounterpartySubAccount(db, l.accountId, l.counterpartyId) }
      : l,
  )
}

/** 補助科目の、渡した項目だけを変える。親の科目と、取込口座の目印は変えられない。 */
export function updateSubAccount(db: DataDb, id: number, patch: SubAccountPatch): void {
  const existing = getSubAccount(db, id)
  const name = (patch.name ?? existing.name).trim()
  if (!name) throw new Error('補助科目名は必須です')
  validateRefs(db, existing.accountId, patch.defaultTaxCategoryId, patch.counterpartyId)
  if (patch.counterpartyId != null) {
    const dupId = findCounterpartySubAccount(db, existing.accountId, patch.counterpartyId)
    if (dupId != null && dupId !== id)
      throw new Error('この勘定科目には、同じ取引先の補助科目がもうあります')
  }
  db.update(subAccounts)
    .set({
      name,
      defaultTaxCategoryId: patch.defaultTaxCategoryId,
      counterpartyId: patch.counterpartyId,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(subAccounts.id, id))
    .run()
}

export function setSubAccountActive(db: DataDb, id: number, isActive: boolean): void {
  setActiveById(db, subAccounts, id, isActive, '補助科目', { touchUpdatedAt: true })
}

// --- 口座マスタ（取込口座 = linked_account_ref を持つ補助科目）F-IMP-8 ---------

/** account_ref に紐づく補助科目が無ければ、指定勘定科目の下に作成して紐付ける（口座マスタ自動登録）。 */
export function ensureLinkedSubAccount(
  db: DataDb,
  accountRef: string,
  accountName: string,
  sourceType: string,
) {
  const existing = db
    .select()
    .from(subAccounts)
    .where(eq(subAccounts.linkedAccountRef, accountRef))
    .all()[0]
  if (existing) return existing
  const accountId = requireAccountIdByName(db, accountName)
  const now = new Date().toISOString()
  db.insert(subAccounts)
    .values({
      accountId,
      name: accountRef,
      linkedAccountRef: accountRef,
      importSourceType: sourceType,
      isActive: true,
      sortOrder: 0,
      createdAt: now,
      updatedAt: now,
    })
    .run()
  return db.select().from(subAccounts).where(eq(subAccounts.linkedAccountRef, accountRef)).all()[0]
}
