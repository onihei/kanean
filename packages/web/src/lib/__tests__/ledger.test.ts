import { describe, expect, it } from 'vitest'
import type { GeneralLedger, LedgerRow } from '../../api.js'
import { ledgerMonths } from '../ledger.js'

const row = (entryDate: string, debit: number, credit: number, balance: number): LedgerRow =>
  ({ ...({} as LedgerRow), entryDate, debit, credit, balance }) as LedgerRow

describe('元帳の月計', () => {
  it('月ごとの計と、期首からの累計、次の月への繰越を付ける', () => {
    const ledger = {
      openingBalance: 1000,
      rows: [
        row('2026-01-05', 500, 0, 1500),
        row('2026-01-20', 0, 200, 1300),
        row('2026-03-01', 0, 300, 1000),
      ],
    } as unknown as GeneralLedger
    expect(ledgerMonths(ledger).map(({ rows, ...m }) => ({ ...m, count: rows.length }))).toEqual([
      {
        month: '2026-01',
        opening: 1000,
        debit: 500,
        credit: 200,
        cumulativeDebit: 500,
        cumulativeCredit: 200,
        closing: 1300,
        count: 2,
      },
      {
        month: '2026-03',
        opening: 1300,
        debit: 0,
        credit: 300,
        cumulativeDebit: 500,
        cumulativeCredit: 500,
        closing: 1000,
        count: 1,
      },
    ])
  })
})
