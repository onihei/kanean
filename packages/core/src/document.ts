import { rewardWithholding, yen, type DocumentTaxRate, type DocumentTotals } from '@kanean/shared'
import { exclusiveTax } from './tax.js'

/**
 * 請求書などの書類の金額（accounting-spec §3・§5）。明細は税抜で持つ。
 * 消費税は、1枚の書類につき税率ごとに1回だけ端数を切り捨てる（適格請求書の決まり）。
 */

export interface DocumentAmountLine {
  /** 税抜の金額。値引きはマイナス。 */
  amount: number
  taxRate: DocumentTaxRate
  /** 源泉徴収の対象にする行か。 */
  withholding: boolean
}

const RATES: readonly DocumentTaxRate[] = [10, 8, 1, 0, null]

export function documentTotals(lines: readonly DocumentAmountLine[]): DocumentTotals {
  const sum = (of: readonly DocumentAmountLine[]) => of.reduce((s, l) => s + l.amount, 0)
  const rates = RATES.flatMap((rate) => {
    const own = lines.filter((l) => l.taxRate === rate && l.amount !== 0)
    if (own.length === 0) return []
    const net = yen(sum(own))
    return [{ rate, net, tax: net > 0 && rate ? exclusiveTax(net, rate) : yen(0) }]
  })
  const subtotal = yen(sum(lines))
  const taxTotal = yen(rates.reduce((s, r) => s + r.tax, 0))
  const total = yen(subtotal + taxTotal)
  // 報酬と消費税を分けて書いた請求書では、税抜の額だけを源泉徴収の基礎にできる。
  const withholdingTotal = rewardWithholding(yen(sum(lines.filter((l) => l.withholding))))
  return {
    subtotal,
    rates,
    taxTotal,
    total,
    withholdingTotal,
    receivable: yen(total - withholdingTotal),
  }
}
