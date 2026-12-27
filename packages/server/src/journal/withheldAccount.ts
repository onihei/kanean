import { and, eq } from 'drizzle-orm'
import { accounts, subAccounts } from '../db/data/schema.js'
import type { DataDb } from '../db/router.js'

export const OWNER_DRAW = '事業主貸'
export const WITHHELD = '源泉所得税'

export interface WithheldAccount {
  accountId: number
  subAccountId: number
}

/** 源泉徴収された所得税を入れる補助科目（事業主貸 ／ 源泉所得税）。確定申告の源泉徴収税額は、この残高から出す。 */
export const findWithheldAccount = (db: DataDb): WithheldAccount | null =>
  db
    .select({ accountId: accounts.id, subAccountId: subAccounts.id })
    .from(subAccounts)
    .innerJoin(accounts, eq(subAccounts.accountId, accounts.id))
    .where(and(eq(accounts.name, OWNER_DRAW), eq(subAccounts.name, WITHHELD)))
    .get() ?? null

export function requireWithheldAccount(db: DataDb): WithheldAccount {
  const found = findWithheldAccount(db)
  if (!found) throw new Error(`${OWNER_DRAW}の補助科目「${WITHHELD}」が見つかりません`)
  return found
}
