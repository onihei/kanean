import { yen, type Yen } from './money.js'

/** 報酬・料金の源泉徴収（accounting-spec §5.1）。率は税制改正で変わる。 */
const THRESHOLD = 1_000_000
/** 1万分率。所得税 10%（100万円を超える部分は 20%）に、その 2.1% の付加税を足した率。 */
const RATE = { upTo: 1021, over: 2042 } as const

/**
 * 報酬・料金の源泉徴収税額（1円未満切捨て）。
 *   = min(base, 100万) × 10.21% + max(base − 100万, 0) × 20.42%
 * base は計算のもとの額（請求書で消費税を分けて書いていれば税抜、分けていなければ税込）。
 */
export function rewardWithholding(base: Yen): Yen {
  if (base <= 0) return yen(0)
  const lower = Math.min(base, THRESHOLD)
  const upper = Math.max(base - THRESHOLD, 0)
  return yen(Math.floor((lower * RATE.upTo + upper * RATE.over) / 10_000))
}

/** 入金で差し引かれる振込手数料とみる上限。これより大きい差は、別の理由で少ないとみて確かめてもらう。 */
export const TRANSFER_FEE_LIMIT = 990

/** 税込の売上から引かれる額。計算のもとを税抜にした場合と、税込にした場合。 */
const withheldFrom = (gross: Yen): readonly [Yen, Yen] => [
  rewardWithholding(yen(Math.round((gross * 10) / 11))),
  rewardWithholding(gross),
]

/**
 * 売上（税込）と入金の差を、源泉徴収税額と差し引かれた振込手数料に分ける。
 * 支払者の端数処理の違い（1円）は通す。どちらの計算とも合わなければ null。
 */
export function explainWithheld(gross: Yen, received: Yen): { withholding: Yen; fee: Yen } | null {
  const gap = gross - received
  const expected = withheldFrom(gross)
  if (expected.some((w) => Math.abs(gap - w) <= 1)) return { withholding: yen(gap), fee: yen(0) }
  const withholding = expected.find((w) => gap > w && gap - w <= TRANSFER_FEE_LIMIT)
  return withholding === undefined ? null : { withholding, fee: yen(gap - withholding) }
}

/** 請求した額と入金の差の内訳。 */
export interface PaidShort {
  withholding: Yen
  fee: Yen
}

/**
 * 入金を待っている額 due と、入金された額の差を、差し引かれた源泉徴収税額と振込手数料に分ける。説明できなければ null。
 * 源泉徴収税額とちょうど合えば源泉徴収、手数料の範囲なら手数料、どちらでもなければ両方とみる。
 * withheld は、もう源泉徴収を引いた額で請求しているとき（二度は引かれない）。
 */
export function explainShort(due: Yen, received: Yen, withheld = false): PaidShort | null {
  const gap = due - received
  if (gap < 0) return null
  const cut = withheld || gap === 0 ? null : explainWithheld(due, received)
  if (cut?.fee === 0) return cut
  return gap <= TRANSFER_FEE_LIMIT ? { withholding: yen(0), fee: yen(gap) } : cut
}

/** 差を説明できなかったときの知らせ。 */
export const shortMessage = (due: Yen, received: Yen): string =>
  `請求額より${(due - received).toLocaleString('ja-JP')}円少なくなっています。差額にできるのは、源泉徴収税額と、${TRANSFER_FEE_LIMIT}円までの振込手数料です`

/** 源泉徴収された売上の仕訳の1行。どの科目に当たるかは役割で表す（deposit は入金された口座、withheld は事業主貸/源泉所得税）。 */
export interface WithheldSaleLine {
  side: 'debit' | 'credit'
  role: 'deposit' | 'receivable' | 'withheld' | 'fee' | 'sale'
  amount: number
}

/**
 * 源泉徴収された売上と、その入金の仕訳。源泉徴収税額は、売上と同じ仕訳に入れる（その年の申告で差し引くため）。
 * 主な相手科目を2行目に置く（取り込んだ明細は、2行目の科目を次の推測に使う）。
 *   終えた日に入金された: 借) 預金 ＋ 源泉 ＋ 手数料 / 貸) 売上
 *   先に仕事を終えていた: 終えた日に 借) 売掛金 ＋ 源泉 / 貸) 売上、入金日に 借) 預金 ＋ 手数料 / 貸) 売掛金
 */
export function withheldSaleEntries({
  gross,
  withholding,
  fee,
  finishedEarlier,
}: {
  gross: number
  withholding: number
  fee: number
  finishedEarlier: boolean
}): {
  sale: WithheldSaleLine[] | null
  deposit: WithheldSaleLine[]
} {
  const net = gross - withholding
  const debit = (role: WithheldSaleLine['role'], amount: number): WithheldSaleLine => ({
    side: 'debit',
    role,
    amount,
  })
  const credit = (role: WithheldSaleLine['role'], amount: number): WithheldSaleLine => ({
    side: 'credit',
    role,
    amount,
  })
  const used = (lines: WithheldSaleLine[]) => lines.filter((l) => l.amount > 0)
  if (!finishedEarlier)
    return {
      sale: null,
      deposit: used([
        debit('deposit', net - fee),
        credit('sale', gross),
        debit('withheld', withholding),
        debit('fee', fee),
      ]),
    }
  return {
    sale: used([debit('receivable', net), credit('sale', gross), debit('withheld', withholding)]),
    deposit: used([debit('deposit', net - fee), credit('receivable', net), debit('fee', fee)]),
  }
}

/**
 * 入金額から、源泉徴収される前の売上（税込）を割り出す。
 * もとの額が unit 円きざみのきりのよい数で、計算が1円まで合うときだけ答える（合わなければ null）。
 */
export function grossBeforeWithholding(
  received: Yen,
  unit: number,
): { gross: Yen; withholding: Yen } | null {
  // 100万円までと、超えたときで、受け取る割合が変わる。見当を付けてから、整数の計算で確かめる。
  for (const taxed of [true, false]) {
    for (const [rate, shift] of [
      [RATE.upTo, 0],
      [RATE.over, (THRESHOLD * (RATE.over - RATE.upTo)) / 10_000],
    ]) {
      const base =
        Math.round(((received - shift) * 10_000) / ((taxed ? 11_000 : 10_000) - rate) / unit) * unit
      if (base <= 0) continue
      const gross = yen(taxed ? base + Math.floor(base / 10) : base)
      const withholding = rewardWithholding(yen(base))
      if (gross - withholding === received) return { gross, withholding }
    }
  }
  return null
}
