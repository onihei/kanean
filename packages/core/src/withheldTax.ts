import { rewardWithholding, yen, type Yen } from '@kanean/shared'

/**
 * 源泉徴収された所得税が、どの年の売上の分かを決める（accounting-spec §5.1）。
 * 申告で差し引くのは、その年の所得のもとになった収入から源泉徴収をされた（されるべき）税額で、
 * 入金の年ではなく売上の年に入れる（所得税法120条1項4号）。
 * - 売上と同じ仕訳にある源泉徴収は、その年の売上の分。
 * - 売掛金の入金で引かれた源泉徴収は、その入金で消した売上の年の分。売掛金は古い売上から消えたものとみる。
 *   請求書と結び付いた入金は、その請求書の売上を消す。
 */

/** 売掛金の1行。key は補助科目。 */
export interface ReceivableMove {
  entryId: number
  key: number | null
  payer: number | null
  side: 'debit' | 'credit'
  amount: number
}

/** 源泉所得税の行のある仕訳。 */
export interface WithheldEntry {
  entryId: number
  payer: number | null
  /** 源泉所得税（借方−貸方）。 */
  withheld: number
  /** 同じ仕訳の売上（貸方−借方）。売上の無い仕訳（入金だけ）は 0。 */
  sales: number
}

export interface WithholdingYear {
  /** 日付の順。 */
  receivables: readonly ReceivableMove[]
  withheld: readonly WithheldEntry[]
}

export interface WithholdingInput {
  /** 売掛金の開始残高（補助科目ごと）。前の年までの売上。 */
  opening: ReadonlyMap<number | null, number>
  year: WithholdingYear
  /** 翌年。年末に残った売掛金の入金を見る。 */
  next: WithholdingYear | null
  /** 請求書と結び付いた入金と、その請求書の売上の仕訳。 */
  links: readonly { paymentId: number; saleId: number }[]
}

export interface WithholdingByPayer {
  payer: number | null
  /** 源泉徴収された売上（税込）。 */
  revenue: Yen
  withholding: Yen
}

export interface WithholdingResult {
  /** この年の売上の分。支払者ごと、源泉徴収の多い順。 */
  rows: WithholdingByPayer[]
  /** この年の入金で引かれたが、前の年までの売上の分（この年の申告に入れない）。 */
  prior: Yen
  /** この年の売上の分で、翌年の入金で引かれた額（rows に入っている）。 */
  later: Yen
  /** rows のうち、入金がまだの売上の分。 */
  unpaid: Yen
  /** 入金を待っている売上で、これまでの入金と同じように源泉徴収されるはずのもの。 */
  expected: { entryId: number; payer: number; receivable: Yen; withholding: Yen }[]
}

/** 売掛金になった売上1件。開始残高は、前の年までの売上をまとめた1件とみる。 */
interface Sale {
  /** 開始残高は null。 */
  entryId: number | null
  payer: number | null
  amount: number
  left: number
}

/** 入金の仕訳が消した売掛金。 */
interface Settled {
  total: number
  /** 前の年までの売上の分。 */
  prior: number
  /** この年の売上の分。 */
  current: number
}

export function attributeWithholding({
  opening,
  year,
  next,
  links,
}: WithholdingInput): WithholdingResult {
  const sales = new Map<number | null, Sale[]>()
  const salesOf = (key: number | null) => sales.get(key) ?? sales.set(key, []).get(key)!
  for (const [key, amount] of opening)
    if (amount > 0) salesOf(key).push({ entryId: null, payer: null, amount, left: amount })
  for (const { side, key, entryId, payer, amount } of year.receivables)
    if (side === 'debit') salesOf(key).push({ entryId, payer, amount, left: amount })

  const salesPaid = new Map<number, Set<number>>()
  for (const { paymentId, saleId } of links)
    salesPaid.set(paymentId, (salesPaid.get(paymentId) ?? new Set()).add(saleId))

  const settle = (moves: readonly ReceivableMove[]): Map<number, Settled> => {
    const settled = new Map<number, Settled>()
    const credits = moves.filter((m) => m.side === 'credit')
    const newer = new Set(
      moves.flatMap((m) => (m.side === 'debit' && moves !== year.receivables ? m.entryId : [])),
    )
    const pay = ({ entryId, amount }: ReceivableMove, order: readonly Sale[]) => {
      const s =
        settled.get(entryId) ??
        settled.set(entryId, { total: 0, prior: 0, current: 0 }).get(entryId)!
      s.total += amount
      let rest = amount
      for (const sale of order) {
        const used = Math.min(rest, sale.left)
        sale.left -= used
        rest -= used
        s[sale.entryId === null ? 'prior' : 'current'] += used
      }
    }
    // 請求書と結び付いた入金を先に当てる。残りの入金に、その売上を取られないように。
    for (const m of credits) {
      const paid = salesPaid.get(m.entryId)
      if (!paid) continue
      const all = salesOf(m.key)
      const own = all.filter((s) => s.entryId !== null && paid.has(s.entryId))
      // この年より前の請求書なら開始残高の分。翌年の請求書なら、この年の売上は消さない。
      pay(
        m,
        own.length > 0 || [...paid].some((id) => newer.has(id))
          ? own
          : all.filter((s) => s.entryId === null),
      )
    }
    for (const m of credits) if (!salesPaid.has(m.entryId)) pay(m, salesOf(m.key))
    return settled
  }

  const byPayer = new Map<number | null, { revenue: number; withholding: number }>()
  const add = (payer: number | null, revenue: number, withholding: number) => {
    const row = byPayer.get(payer) ?? byPayer.set(payer, { revenue: 0, withholding: 0 }).get(payer)!
    row.revenue += revenue
    row.withholding += withholding
  }
  /** 源泉徴収をする支払者と、その計算のもと（税抜か税込か）。 */
  const habits = new Map<number, 'net' | 'gross'>()
  const learn = ({ payer, withheld }: WithheldEntry, gross: number) => {
    if (payer !== null && withheld > 0)
      habits.set(payer, Math.abs(withheld - rewardWithholding(netOf(gross))) <= 1 ? 'net' : 'gross')
  }

  let prior = 0
  const settledNow = settle(year.receivables)
  for (const e of year.withheld) {
    const paid = e.sales === 0 ? settledNow.get(e.entryId) : undefined
    if (!paid) {
      add(e.payer, e.sales, e.withheld)
      learn(e, e.sales)
      continue
    }
    const before = Math.round((e.withheld * paid.prior) / paid.total)
    prior += before
    add(e.payer, paid.total - paid.prior, e.withheld - before)
    learn(e, paid.total)
  }

  let later = 0
  const settledNext = next ? settle(next.receivables) : new Map<number, Settled>()
  for (const e of next?.withheld ?? []) {
    const paid = e.sales === 0 ? settledNext.get(e.entryId) : undefined
    if (!paid) continue
    const ours = Math.round((e.withheld * paid.current) / paid.total)
    later += ours
    add(e.payer, paid.current, ours)
    learn(e, paid.total)
  }

  const withheldAtSale = new Map(
    year.withheld.filter((e) => e.sales !== 0).map((e) => [e.entryId, e.withheld]),
  )
  let unpaid = 0
  const expected: WithholdingResult['expected'] = []
  for (const sale of [...sales.values()].flat()) {
    if (sale.entryId === null || sale.left === 0) continue
    const withheld = withheldAtSale.get(sale.entryId)
    if (withheld !== undefined) unpaid += Math.round((withheld * sale.left) / sale.amount)
    const habit = sale.payer === null ? undefined : habits.get(sale.payer)
    if (withheld !== undefined || !habit || sale.left !== sale.amount) continue
    const withholding = rewardWithholding(habit === 'net' ? netOf(sale.amount) : yen(sale.amount))
    expected.push({
      entryId: sale.entryId,
      payer: sale.payer!,
      receivable: yen(sale.amount),
      withholding,
    })
  }

  return {
    rows: [...byPayer]
      .filter(([, r]) => r.withholding !== 0)
      .map(([payer, r]) => ({ payer, revenue: yen(r.revenue), withholding: yen(r.withholding) }))
      .sort((a, b) => b.withholding - a.withholding),
    prior: yen(prior),
    later: yen(later),
    unpaid: yen(unpaid),
    expected,
  }
}

/** 税込の額から、税抜の額。 */
const netOf = (gross: number): Yen => yen(Math.round((gross * 10) / 11))
