import { eq } from 'drizzle-orm'
import { yen } from '@kanean/shared'
import {
  accountBalance,
  rolloverOpeningBalances,
  type RolloverAccountRow,
  type RolloverOpeningBalance,
} from '@kanean/core'
import type { DataDb, DataTx } from '../db/router.js'
import { openingBalances } from '../db/data/schema.js'
import { openFiscalYears, requireAccountIdByName } from '../db/lookups.js'
import { accountAggregates, totalsBySub } from '../reports/base.js'
import { previewCapitalTransfer } from './capitalTransfer.js'

/**
 * 前年度から翌年度への繰越残高（accounting-spec §1.3）。
 *
 * 資産・負債の期末残高を**補助科目別**に写し、事業主貸・事業主借・控除前所得は元入金へまとめる。
 * 前年度を締めるまでは、翌年度の開始残高は前年度の仕訳とともに動く**暫定値**として扱い、
 * 参照のたびに前年度の残高へ合わせる（{@link syncCarryForward}）。締めた時点の値で確定する。
 */

const ASSET_LIABILITY_SECTIONS = new Set([
  '流動資産',
  '固定資産',
  '繰延資産',
  '流動負債',
  '固定負債',
])
const MOTOIRE = '元入金'

/** この年度の残高から、翌年度の開始残高を計算する（書き込まない）。 */
export function carryForwardBalances(
  db: DataDb,
  fiscalYearId: number,
): { nextMotoire: number; rows: RolloverOpeningBalance[] } {
  const nextMotoire = previewCapitalTransfer(db, fiscalYearId).nextMotoire
  // 資本セクションは除外する（事業主貸/借はリセット、元入金は nextMotoire）。
  const totals = totalsBySub(db, fiscalYearId)
  const assetLiabilityRows: RolloverAccountRow[] = accountAggregates(db, fiscalYearId)
    .filter((r) => r.reportType === 'BS' && ASSET_LIABILITY_SECTIONS.has(r.section))
    .flatMap((r) =>
      [...totals.get(r.accountId)!].map(([subAccountId, { debit, credit }]) => ({
        accountId: r.accountId,
        subAccountId,
        normalBalance: r.normalBalance,
        balance: accountBalance(r.normalBalance, yen(debit), yen(credit)),
      })),
    )
  const rows = rolloverOpeningBalances({
    assetLiabilityRows,
    motoireAccountId: requireAccountIdByName(db, MOTOIRE),
    nextMotoire,
  })
  return { nextMotoire, rows }
}

/** 年度の開始残高を、渡した内容に置き換える。 */
export function replaceOpeningBalances(
  db: DataDb | DataTx,
  fiscalYearId: number,
  rows: readonly RolloverOpeningBalance[],
): void {
  db.delete(openingBalances).where(eq(openingBalances.fiscalYearId, fiscalYearId)).run()
  for (const { accountId, subAccountId, side, amount } of rows) {
    db.insert(openingBalances).values({ fiscalYearId, accountId, subAccountId, side, amount }).run()
  }
}

const keyOf = (r: {
  accountId: number
  subAccountId: number | null
  side: string
  amount: number
}): string => [r.accountId, r.subAccountId, r.side, r.amount].join('/')

/** 前回合わせてから書き込みが無ければ計算を省くための、帳簿ごとの記録（SQLite の total_changes）。 */
const syncedAt = new WeakMap<object, number>()

/**
 * 前年度がまだ開いている年度の開始残高を、前年度の残高に合わせる。
 * 開いている年度が1本なら何もしない。内容が同じなら書き込まない。
 */
export function syncCarryForward(db: DataDb): void {
  const open = openFiscalYears(db)
  if (open.length < 2) return
  const changes = (): number => db.$client.prepare('SELECT total_changes()').pluck().get() as number
  if (syncedAt.get(db.$client) === changes()) return
  for (const [i, prior] of open.slice(0, -1).entries()) {
    const next = open[i + 1]
    const { rows } = carryForwardBalances(db, prior.id)
    const current = db
      .select()
      .from(openingBalances)
      .where(eq(openingBalances.fiscalYearId, next.id))
      .all()
    const same =
      current.length === rows.length &&
      new Set([...current, ...rows].map(keyOf)).size === rows.length
    if (!same) db.transaction((tx) => replaceOpeningBalances(tx, next.id, rows))
  }
  syncedAt.set(db.$client, changes())
}
