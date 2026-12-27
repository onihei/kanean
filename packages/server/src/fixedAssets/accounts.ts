import { eq } from 'drizzle-orm'
import { assetKindOf, type AssetKind, type RecordMethod } from '@kanean/shared'
import type { DataDb } from '../db/router.js'
import { accountCategories, accounts, businessSettings, statementItems } from '../db/data/schema.js'
import type { AssetRow } from './rows.js'

/** 固定資産台帳と勘定科目の対応。 */

export const ACCUMULATED = '減価償却累計額'
export const DEPRECIATION = '減価償却費'
export const OWNER_DRAW = '事業主貸'
export const OWNER_PAID = '事業主借'

export interface AssetAccount {
  id: number
  name: string
  /** 決算書の科目。 */
  item: string
  kind: AssetKind
}

/** 台帳に入れる資産の科目（使わなくした科目も含む）。 */
export function assetAccounts(db: DataDb): Map<number, AssetAccount> {
  const rows = db
    .select({
      id: accounts.id,
      name: accounts.name,
      item: statementItems.name,
      category: accountCategories.name,
    })
    .from(accounts)
    .innerJoin(statementItems, eq(accounts.statementItemId, statementItems.id))
    .innerJoin(accountCategories, eq(statementItems.categoryId, accountCategories.id))
    .all()
  return new Map(
    rows.flatMap(({ id, name, item, category }) => {
      const kind = assetKindOf({ category, statementItem: item })
      return kind === null ? [] : [[id, { id, name, item, kind }]]
    }),
  )
}

export function recordMethodOf(db: DataDb): RecordMethod {
  const row = db
    .select({ method: businessSettings.depreciationRecordMethod })
    .from(businessSettings)
    .all()[0]
  return row?.method === 'direct' ? 'direct' : 'indirect'
}

/**
 * 償却した分を、減価償却累計額に溜めずに資産の科目から直接引くか。
 * 間接法でも、形のない資産（無形固定資産・繰延資産）と一括償却資産は直接引く（一括償却は処分の仕訳が無く、累計額を取り崩す機会が無い）。
 */
export function writesOffDirectly(
  asset: Pick<AssetRow, 'accountId' | 'depreciationMethod'>,
  assetAccountsById: ReadonlyMap<number, AssetAccount>,
  recordMethod: RecordMethod,
): boolean {
  if (recordMethod === 'direct') return true
  if (asset.accountId == null) return false
  const kind = assetAccountsById.get(asset.accountId)?.kind
  return (
    asset.depreciationMethod === 'lump_sum' ||
    (kind !== undefined && kind !== 'equipment' && kind !== 'building')
  )
}
