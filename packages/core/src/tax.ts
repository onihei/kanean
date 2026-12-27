import { type Yen, yen, applyRate, type Rounding, type TaxRate } from '@kanean/shared'

/**
 * 消費税の税率と、明細1行の税額（accounting-spec §2.3・§4.2）。
 * 申告額の計算は consumptionTax.ts。
 */

/**
 * 税込金額から内税を逆算する（accounting-spec §4.2）。
 *   tax = 金額 − 金額 ÷ (1 + rate/100) = 金額 × rate / (100 + rate)
 * 整数 num/den 按分（applyRate）で桁落ちなく算出。端数は呼び出し側設定（既定 floor）。
 * rate<=0（非課税/対象外）は 0。
 */
export function inclusiveTax(
  grossTaxIncluded: Yen,
  rate: number,
  rounding: Rounding = 'floor',
): Yen {
  if (rate <= 0) return yen(0)
  return applyRate(grossTaxIncluded, rate, 100 + rate, rounding)
}

/**
 * 税抜（本体）金額から消費税額を算出する（税抜経理・§4.2）。
 *   tax = 本体 × rate/100
 */
export function exclusiveTax(base: Yen, rate: number, rounding: Rounding = 'floor'): Yen {
  if (rate <= 0) return yen(0)
  return applyRate(base, rate, 100, rounding)
}

/** 国税の割合（整数の分数・applyRate 用）。10% → 7.8%、軽減8% → 6.24%、飲食料品1% → 0.78%。 */
export const NATIONAL_FRACTION: Readonly<Record<TaxRate, { num: number; den: number }>> = {
  10: { num: 78, den: 1000 },
  8: { num: 624, den: 10000 },
  1: { num: 78, den: 10000 },
}

/** 課税標準額に国税の割合を掛ける（円未満切捨て）。 */
export function nationalTaxOf(net: Yen, rate: TaxRate): Yen {
  const f = NATIONAL_FRACTION[rate]
  return applyRate(net, f.num, f.den, 'floor')
}
