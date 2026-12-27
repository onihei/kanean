import type { StockState } from '@kanean/shared'
import { and, eq, inArray, notInArray } from 'drizzle-orm'
import { yen, isYen } from '@kanean/shared'
import type { DataDb } from '../db/router.js'
import { journalEntries, journalLines, openingBalances } from '../db/data/schema.js'
import { requireAccountIdByName, requireFiscalYear } from '../db/lookups.js'
import { accountAggregates } from '../reports/reports.js'
import { bookedClosingEntries, replaceClosingEntries, type ClosingEntry } from './entries.js'

/**
 * 棚卸（accounting-spec §1.4）。期首の在庫を売上原価へ移し、期末に数えた在庫を資産に戻す。
 *   借) 期首商品棚卸高 / 貸) 商品（期首の額）
 *   借) 商品 / 貸) 期末商品棚卸高（数えた額）
 * 貯蔵品（切手や消耗品の残り）は売上原価に入れないので、ここでは扱わない。
 */
const STOCK_ACCOUNTS = ['商品', '製品', '材料', '仕掛品'] as const
const OPENING = '期首商品棚卸高'
const CLOSING = '期末商品棚卸高'
const PURCHASES = '当期仕入高'
const OWN_USE = '家事消費等'

export function stockState(db: DataDb, fiscalYearId: number): StockState {
  const booked = bookedClosingEntries(db, fiscalYearId, 'stock')
  const closingId = requireAccountIdByName(db, CLOSING)
  const items = stockAccounts(db, fiscalYearId).map((a) => {
    const line = booked
      .flatMap((e) => (e.lines.some((l) => l.accountId === closingId) ? e.lines : []))
      .find((l) => l.accountId === a.accountId)
    return { ...a, closing: booked.length === 0 ? null : yen(line?.amount ?? 0) }
  })
  const balances = accountAggregates(db, fiscalYearId)
  return {
    items,
    purchases: yen(
      balances
        .filter((r) => r.categoryName === PURCHASES)
        .reduce((s, r) => s + (r.contra ? -r.balance : r.balance), 0),
    ),
    ownUse: balances.find((r) => r.accountName === OWN_USE)?.balance ?? yen(0),
    manual: hasManualEntries(db, fiscalYearId),
  }
}

/** 期末に数えた額から、棚卸の仕訳を入れる（入っていれば入れ替える）。 */
export function postStock(
  db: DataDb,
  fiscalYearId: number,
  counted: readonly { accountId: number; amount: number }[],
): StockState {
  const fiscalYear = requireFiscalYear(db, fiscalYearId)
  if (hasManualEntries(db, fiscalYearId))
    throw new Error(
      '期首・期末の棚卸高が、仕訳入力ですでに入っています。二重にならないよう、先にその仕訳を消してください',
    )
  const accounts = stockAccounts(db, fiscalYearId)
  for (const { accountId, amount } of counted) {
    if (!accounts.some((a) => a.accountId === accountId))
      throw new Error('棚卸に使えない勘定科目です')
    if (!isYen(amount) || amount < 0) throw new Error('期末の在庫は0円以上で入力してください')
  }
  const openingId = requireAccountIdByName(db, OPENING)
  const closingId = requireAccountIdByName(db, CLOSING)
  const entries = accounts.flatMap(({ accountId, name, opening }): ClosingEntry[] => {
    const closing = counted.find((c) => c.accountId === accountId)?.amount ?? 0
    const move = (kind: string, debit: number, credit: number, amount: number): ClosingEntry[] =>
      amount > 0
        ? [
            {
              ref: `${accountId}/${kind}`,
              description: `棚卸 ${kind}の${name}`,
              lines: [
                { side: 'debit', accountId: debit, amount },
                { side: 'credit', accountId: credit, amount },
              ],
            },
          ]
        : []
    return [
      ...move('期首', openingId, accountId, opening),
      ...move('期末', accountId, closingId, closing),
    ]
  })
  db.transaction((tx) => replaceClosingEntries(tx, fiscalYear, 'stock', entries))
  return stockState(db, fiscalYearId)
}

function stockAccounts(
  db: DataDb,
  fiscalYearId: number,
): { accountId: number; name: string; opening: ReturnType<typeof yen> }[] {
  const ids = STOCK_ACCOUNTS.map((name) => ({ accountId: requireAccountIdByName(db, name), name }))
  const rows = db
    .select({
      accountId: openingBalances.accountId,
      side: openingBalances.side,
      amount: openingBalances.amount,
    })
    .from(openingBalances)
    .where(
      and(
        eq(openingBalances.fiscalYearId, fiscalYearId),
        inArray(
          openingBalances.accountId,
          ids.map((a) => a.accountId),
        ),
      ),
    )
    .all()
  return ids.map((a) => ({
    ...a,
    opening: yen(
      rows
        .filter((r) => r.accountId === a.accountId)
        .reduce((s, r) => s + (r.side === 'debit' ? r.amount : -r.amount), 0),
    ),
  }))
}

/** 期首・期末の棚卸高に、この画面以外から入れた仕訳があるか。 */
function hasManualEntries(db: DataDb, fiscalYearId: number): boolean {
  return (
    db
      .select({ id: journalLines.id })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
      .where(
        and(
          eq(journalEntries.fiscalYearId, fiscalYearId),
          notInArray(journalEntries.source, ['stock']),
          inArray(journalLines.accountId, [
            requireAccountIdByName(db, OPENING),
            requireAccountIdByName(db, CLOSING),
          ]),
        ),
      )
      .limit(1)
      .all().length > 0
  )
}
