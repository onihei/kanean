import type { FilingTaxKind } from '@kanean/shared'

/** 申告と納付の期限（YYYY-MM-DD）。所得税は翌年3月15日・消費税は翌年3月31日で、土日に当たれば次の月曜になる。 */
export function filingDeadline(year: number, tax: FilingTaxKind): string {
  const due = new Date(Date.UTC(year + 1, 2, tax === 'income_tax' ? 15 : 31))
  const weekday = due.getUTCDay()
  if (weekday === 6) due.setUTCDate(due.getUTCDate() + 2)
  if (weekday === 0) due.setUTCDate(due.getUTCDate() + 1)
  return due.toISOString().slice(0, 10)
}
