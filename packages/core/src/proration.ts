import { yen, type Yen } from '@kanean/shared'

/** 家事と兼ねている経費の額と、事業で使う割合（%・0.1 きざみ）。 */
export interface SharedExpense {
  amount: number
  businessRatio: number
}

/** 家事分の重み（額 × 家事の千分率）。整数で掛けて桁落ちを避ける。 */
export const householdWeight = ({ amount, businessRatio }: SharedExpense): number =>
  amount * (1000 - Math.round(businessRatio * 10))

/** 家事分の合計。円未満は最後に1度だけ切り捨てる。返金のほうが多ければ0。 */
export function householdTotal(expenses: readonly SharedExpense[]): Yen {
  const weight = expenses.reduce((t, e) => t + householdWeight(e), 0)
  return yen(weight > 0 ? Math.floor(weight / 1000) : 0)
}

/**
 * 額を、重みの割合で分ける。円未満を切り捨てた余りは、端数の大きいところから1円ずつ足すので、合計は元の額と一致する。
 * 重みの合計が0以下なら、分けられないので null。
 */
export function allot(amount: Yen, weights: readonly number[]): Yen[] | null {
  const total = weights.reduce((t, w) => t + w, 0)
  if (total <= 0) return null
  const shares = weights.map((w, i) => {
    const product = BigInt(amount) * BigInt(w)
    const remainder = ((product % BigInt(total)) + BigInt(total)) % BigInt(total)
    return {
      i,
      weight: w,
      remainder: Number(remainder),
      part: Number((product - remainder) / BigInt(total)),
    }
  })
  const left = amount - shares.reduce((t, s) => t + s.part, 0)
  const favoured = [...shares]
    .sort((a, b) => b.remainder - a.remainder || b.weight - a.weight || a.i - b.i)
    .slice(0, left)
  for (const s of favoured) s.part += 1
  return shares.map((s) => yen(s.part))
}
