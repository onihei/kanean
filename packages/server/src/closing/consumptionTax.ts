import type { ClosingEntriesState } from '@kanean/shared'
import type { DataDb } from '../db/router.js'
import { requireAccountIdByName, requireFiscalYear, taxYearOfFiscalYear } from '../db/lookups.js'
import { buildConsumptionTaxReturn } from '../taxreturn/consumptionTax.js'
import {
  bookedClosingEntries,
  closingEntriesState,
  debitTo,
  replaceClosingEntries,
  type ClosingEntry,
} from './entries.js'

/**
 * 消費税の未払計上（accounting-spec §2）。税込経理では、消費税は申告書を出した年の経費になるが、
 * 期末に未払として計上すれば、その年の経費にできる（どちらにするかは事業主が選ぶ）。
 *   借) 租税公課 / 貸) 未払消費税（これから納める額）
 */
const EXPENSE = '租税公課'
export const TAX_PAYABLE = '未払消費税'

/** 計上できる額が無ければ空。消費税を計算しない（免税など）なら null。 */
function plan(db: DataDb, fiscalYearId: number): ClosingEntry[] | null {
  const { calc } = buildConsumptionTaxReturn(db, fiscalYearId)
  if (!calc) return null
  if (calc.payable <= 0) return []
  return [
    {
      ref: String(fiscalYearId),
      description: `${taxYearOfFiscalYear(db, fiscalYearId)}年分の消費税（未払計上）`,
      lines: [
        { side: 'debit', accountId: requireAccountIdByName(db, EXPENSE), amount: calc.payable },
        {
          side: 'credit',
          accountId: requireAccountIdByName(db, TAX_PAYABLE),
          amount: calc.payable,
        },
      ],
    },
  ]
}

export function consumptionAccrualState(
  db: DataDb,
  fiscalYearId: number,
): ClosingEntriesState | null {
  const entries = plan(db, fiscalYearId)
  const booked = bookedClosingEntries(db, fiscalYearId, 'consumption_tax')
  // 計上したあとで免税や一般課税に変えたら、入っている仕訳を取り消すように知らせる。
  if (entries === null && booked.length === 0) return null
  return closingEntriesState(entries ?? [], booked, debitTo(requireAccountIdByName(db, EXPENSE)))
}

/** 未払計上の仕訳を入れる（accrue=false で取り消す）。納める額が無くなっていれば、入っている仕訳を消す。 */
export function postConsumptionAccrual(db: DataDb, fiscalYearId: number, accrue: boolean): void {
  const entries = accrue ? (plan(db, fiscalYearId) ?? []) : []
  if (
    accrue &&
    entries.length === 0 &&
    bookedClosingEntries(db, fiscalYearId, 'consumption_tax').length === 0
  )
    throw new Error('未払に計上する消費税がありません')
  const fiscalYear = requireFiscalYear(db, fiscalYearId)
  db.transaction((tx) => replaceClosingEntries(tx, fiscalYear, 'consumption_tax', entries))
}
