import { applyRate, yen, type Yen } from './money.js'

/** 書類の明細の数量。小数第3位まで（1.25時間・0.5人日など）。 */
const UNIT = 1000

export const isDocumentQuantity = (q: number): boolean =>
  Number.isFinite(q) && Math.abs(q * UNIT - Math.round(q * UNIT)) < 1e-6

/** 数量×単価（円未満切捨て）。値引きの行はマイナスになる。 */
export function documentLineAmount(unitPrice: number, quantity: number): Yen {
  const count = Math.round(quantity * UNIT)
  const size = applyRate(yen(Math.abs(unitPrice)), Math.abs(count), UNIT, 'floor')
  return yen(unitPrice < 0 === count < 0 ? size : -size)
}
