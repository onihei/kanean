import {
  explainShort,
  grossBeforeWithholding,
  yen,
  type PaidShort,
  type ReceivableCollection,
  type SplitLine,
  type Yen,
} from '@kanean/shared'
import { subAccounts } from '../db/data/schema.js'
import { requireAccountIdByName } from '../db/lookups.js'
import type { DataDb } from '../db/router.js'
import { openReceivables, RECEIVABLE, type OpenReceivables } from './openReceivables.js'
import type { Payer } from './payers.js'
import { findWithheldAccount, OWNER_DRAW, WITHHELD } from './withheldAccount.js'

/** もう入れた売上（売掛金）の入金。差し引かれた源泉徴収税額と振込手数料を分けて、売掛金を消す。 */

export const FEE = '支払手数料'

/** 入金で減らす売掛金の額と、差し引かれていた源泉所得税・振込手数料。 */
export interface Collection extends PaidShort {
  receivable: number
  /** 入金待ちの売上と、額が1円まで合った。 */
  matched: boolean
}

export const sum = (amounts: readonly number[]): number => amounts.reduce((a, b) => a + b, 0)

/** 入金の額が、入金待ちの売上（古い順）のどれと1円まで合うか。古いほうから何件分かをまとめた額でも見る。 */
export function matchDue(amount: Yen, due: readonly number[]): Collection | null {
  const totals = [...due.map((_, i) => sum(due.slice(0, i + 1))), ...due.slice(1)]
  const found = totals.flatMap((receivable) => {
    const short = explainShort(yen(receivable), amount)
    return short ? [{ receivable, ...short, matched: true }] : []
  })
  return found.find((c) => c.receivable === amount) ?? found[0] ?? null
}

/**
 * 入金を、入金待ちの売掛金 due（古い順）に当てる（純関数）。足りなければ null（まだ入れていない売上の入金とみる）。
 * どの売上とも合わなければ、入金額や前回の分け方から源泉徴収とみた内訳 withheld で消し、それも無ければ入金の額だけ消す。
 */
export function collect(
  amount: Yen,
  due: readonly number[],
  withheld: Omit<Collection, 'matched'> | null,
): Collection | null {
  const left = sum(due)
  const matched = matchDue(amount, due)
  if (matched) return matched
  if (withheld && left >= withheld.receivable) return { ...withheld, matched: false }
  return left >= amount
    ? { receivable: amount, withholding: yen(0), fee: yen(0), matched: false }
    : null
}

/** 売掛金を消す仕訳の、口座でない側の行。 */
export function collectionLines(
  db: DataDb,
  { accountId }: OpenReceivables,
): (
  settled: Omit<Collection, 'matched'>,
  subAccountId: number | null,
  payer: Payer | null,
) => SplitLine[] {
  const names = new Map(
    db
      .select({ id: subAccounts.id, name: subAccounts.name })
      .from(subAccounts)
      .all()
      .map((s) => [s.id, s.name]),
  )
  const withheld = findWithheldAccount(db)
  const feeId = requireAccountIdByName(db, FEE)
  return ({ receivable, withholding, fee }, subAccountId, payer) => {
    const theirs = {
      counterpartyId: payer?.id ?? null,
      counterpartyName: payer?.name ?? null,
      departmentId: null,
      taxCategoryId: null,
    }
    const lines: SplitLine[] = [
      {
        side: 'credit',
        accountId: accountId!,
        accountName: RECEIVABLE,
        subAccountId,
        subAccountName: (subAccountId !== null && names.get(subAccountId)) || null,
        ...theirs,
        amount: receivable,
      },
      ...(withheld
        ? [
            {
              side: 'debit' as const,
              ...withheld,
              accountName: OWNER_DRAW,
              subAccountName: WITHHELD,
              ...theirs,
              amount: withholding,
            },
          ]
        : []),
      {
        side: 'debit',
        accountId: feeId,
        accountName: FEE,
        subAccountId: null,
        subAccountName: null,
        ...theirs,
        counterpartyId: null,
        counterpartyName: null,
        amount: fee,
      },
    ]
    return lines.filter((l) => l.amount > 0)
  }
}

/** 源泉徴収とみる入金の、もとの額のきざみ。 */
const UNIT = 100

/** この取引先の、その日に入金を待っている売掛金と、入金がその分だとしたときの分け方。 */
export function collectionFor(
  db: DataDb,
  { counterpartyId, date, amount }: { counterpartyId: number; date: string; amount: number | null },
): ReceivableCollection {
  const receivables = openReceivables(db)
  const subAccountId = receivables.subOf(counterpartyId)
  const due = subAccountId === null ? [] : receivables.due(date, subAccountId)
  const withheld = amount === null ? null : grossBeforeWithholding(yen(amount), UNIT)
  const settled =
    amount === null
      ? null
      : collect(
          yen(amount),
          due,
          withheld && {
            receivable: withheld.gross,
            withholding: withheld.withholding,
            fee: yen(0),
          },
        )
  return {
    left: yen(sum(due)),
    lines:
      settled &&
      collectionLines(db, receivables)(settled, subAccountId, receivables.payerOf(subAccountId)),
  }
}
