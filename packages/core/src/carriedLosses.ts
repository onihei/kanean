import { yen, type Yen } from '@kanean/shared'

/**
 * 赤字（純損失）の繰越控除（所得税法70条・accounting-spec §11）。
 *
 * 青色申告の年に、ほかの所得と差し引きしても残った赤字は、翌年から3年間、所得から引ける。
 * 古い年の赤字から順に、その年の所得まで引き、残りは次の年へ回す。3年前の赤字の残りは引けなくなる。
 *
 * 白色申告の年の赤字で繰り越せるのは、変動所得と被災した事業用資産の損失だけなので、ここでは生じさせない。
 * 特定非常災害の5年間の繰越しと、雑損失の繰越しは扱わない。
 *
 * ⚠️ legalRisk:high — 赤字の年から毎年続けて申告していること、繰戻し還付を受けた分を除くことは、本人の確認が前提。
 */

/** 赤字を繰り越せる年数。 */
export const LOSS_CARRY_YEARS = 3

/** 赤字の年 → まだ引いていない額。 */
export type LossesByYear = Readonly<Record<number, number>>

export interface CarriedLossUse {
  /** 赤字が出た年。 */
  year: number
  amount: Yen
  /** 今年の所得から引いた額。 */
  used: Yen
  left: Yen
}

export interface CarriedLossResult {
  /** 3年前から前の年まで、古い順。 */
  years: CarriedLossUse[]
  used: Yen
  /** 翌年へ繰り越す赤字。今年の赤字を含み、3年前のものは含まない。 */
  next: LossesByYear
  /** 申告書の第四表（損失申告用）がいるか。所得が赤字か、繰り越した赤字を引ききれない年。 */
  lossForm: boolean
}

export interface CarriedLossInput {
  year: number
  /** 合計所得金額（赤字ならマイナス）。 */
  totalIncome: Yen
  losses: LossesByYear
  /** 今年が青色申告か。今年の赤字を翌年へ繰り越せるのは青色申告だけ。 */
  blue: boolean
}

export function applyCarriedLosses({
  year,
  totalIncome,
  losses,
  blue,
}: CarriedLossInput): CarriedLossResult {
  let income = Math.max(0, totalIncome)
  const years = Array.from({ length: LOSS_CARRY_YEARS }, (_, i): CarriedLossUse => {
    const from = year - LOSS_CARRY_YEARS + i
    const amount = Math.max(0, losses[from] ?? 0)
    const used = Math.min(amount, income)
    income -= used
    return { year: from, amount: yen(amount), used: yen(used), left: yen(amount - used) }
  })
  const kept = years.slice(1).filter((y) => y.left > 0)
  return {
    years,
    used: yen(years.reduce((sum, y) => sum + y.used, 0)),
    next: Object.fromEntries([
      ...kept.map((y) => [y.year, y.left] as const),
      ...(blue && totalIncome < 0 ? [[year, -totalIncome] as const] : []),
    ]),
    lossForm: totalIncome < 0 || years.some((y) => y.left > 0),
  }
}
