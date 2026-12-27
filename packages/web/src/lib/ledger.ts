import type { GeneralLedger, LedgerRow, SubLedger } from '../api.js'

/** 元帳を月ごとに区切り、月計と累計を付ける。 */
export interface LedgerMonth {
  /** YYYY-MM */
  month: string
  /** 前月からの繰越。 */
  opening: number
  rows: LedgerRow[]
  debit: number
  credit: number
  /** 期首からの累計。 */
  cumulativeDebit: number
  cumulativeCredit: number
  closing: number
}

export function ledgerMonths(ledger: GeneralLedger | SubLedger): LedgerMonth[] {
  const months: LedgerMonth[] = []
  for (const row of ledger.rows) {
    const month = row.entryDate.slice(0, 7)
    let m = months[months.length - 1]
    if (m?.month !== month) {
      m = {
        month,
        opening: m ? m.closing : ledger.openingBalance,
        rows: [],
        debit: 0,
        credit: 0,
        cumulativeDebit: m?.cumulativeDebit ?? 0,
        cumulativeCredit: m?.cumulativeCredit ?? 0,
        closing: 0,
      }
      months.push(m)
    }
    m.rows.push(row)
    m.debit += row.debit
    m.credit += row.credit
    m.cumulativeDebit += row.debit
    m.cumulativeCredit += row.credit
    m.closing = row.balance
  }
  return months
}

/** 元帳のうち、見ている期間（month が null なら1年）の動きと、前後の残高。 */
export function ledgerPeriod(
  ledger: GeneralLedger | SubLedger,
  month: string | null,
): { months: LedgerMonth[]; opening: number; closing: number } {
  const all = ledgerMonths(ledger)
  const months = month ? all.filter((m) => m.month === month) : all
  const before = month ? all.filter((m) => m.month < month).at(-1) : undefined
  const opening = before?.closing ?? ledger.openingBalance
  return { months, opening, closing: months.at(-1)?.closing ?? opening }
}
