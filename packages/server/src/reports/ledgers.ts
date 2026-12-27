import { and, asc, eq, inArray, isNull, lte, ne, type SQL } from 'drizzle-orm'
import {
  type GeneralLedger,
  type LedgerRow,
  NO_SUB_ACCOUNT,
  type Period,
  type SubLedger,
  type Yen,
  yen,
} from '@kanean/shared'

export type { GeneralLedger, LedgerRow, SubLedger }
import { accountBalance, type Side } from '@kanean/core'
import type { DataDb } from '../db/router.js'
import { assertValidPeriod } from './base.js'
import {
  accounts,
  counterparties,
  journalEntries,
  journalLines,
  openingBalances,
  subAccounts,
  taxCategories,
} from '../db/data/schema.js'

/** 元帳（総勘定元帳・補助元帳）。reports.ts（B3=#116）から分割。 */

// --- 総勘定元帳 ------------------------------------------------------------

interface Counter {
  account: string
  sub: string | null
}

/**
 * 仕訳ごと・側ごとの科目を1クエリで集める。元帳の行の相手は、その行と反対側の科目。
 * 1科目に決まればその名前、複数なら「諸口」。補助科目も1つに決まるときだけ添える。
 */
export function resolveCounters(
  db: DataDb,
  entryIds: number[],
): (entryId: number, side: Side) => Counter {
  const bySide = new Map<string, { accountId: number; account: string; sub: string | null }[]>()
  if (entryIds.length > 0) {
    const lines = db
      .select({
        entryId: journalLines.entryId,
        side: journalLines.side,
        accountId: journalLines.accountId,
        account: accounts.name,
        sub: subAccounts.name,
      })
      .from(journalLines)
      .innerJoin(accounts, eq(journalLines.accountId, accounts.id))
      .leftJoin(subAccounts, eq(journalLines.subAccountId, subAccounts.id))
      .where(inArray(journalLines.entryId, entryIds))
      .all()
    for (const { entryId, side, ...line } of lines) {
      const key = `${entryId}:${side}`
      bySide.set(key, [...(bySide.get(key) ?? []), line])
    }
  }
  return (entryId, side) => {
    const others = bySide.get(`${entryId}:${side === 'debit' ? 'credit' : 'debit'}`) ?? []
    if (new Set(others.map((o) => o.accountId)).size !== 1)
      return { account: others.length === 0 ? '—' : '諸口', sub: null }
    return {
      account: others[0].account,
      sub: new Set(others.map((o) => o.sub)).size === 1 ? others[0].sub : null,
    }
  }
}

/**
 * 元帳の共通核（B3=#116）。総勘定元帳と補助元帳の違いは、対象の絞り込み列（開始残高・明細）だけ。
 * orderBy（entryDate, entryId, lineNo）は厳守（累積残高と表示順の正）。
 * period を指定すると、その前までの動きを繰越にまとめ、期間中の行だけを出す。
 */
function buildLedger(
  db: DataDb,
  fiscalYearId: number,
  normal: Side,
  opts: {
    /** 期首繰越（開始残高）の対象条件（accountId 軸 or subAccountId 軸）。 */
    openingCond: SQL
    /** 仕訳明細の対象条件（accountId 軸 or subAccountId 軸）。 */
    lineCond: SQL
  },
  period?: Period,
): { openingBalance: Yen; rows: LedgerRow[]; closingBalance: Yen } {
  assertValidPeriod(period)
  // 期首繰越（開始残高）。
  const ob = db
    .select()
    .from(openingBalances)
    .where(and(eq(openingBalances.fiscalYearId, fiscalYearId), opts.openingCond))
    .all()
  const openDebit = yen(ob.filter((o) => o.side === 'debit').reduce((s, o) => s + o.amount, 0))
  const openCredit = yen(ob.filter((o) => o.side === 'credit').reduce((s, o) => s + o.amount, 0))
  const opening = accountBalance(normal, openDebit, openCredit)

  // 対象を含む confirmed 仕訳の明細（日付順）。
  const lines = db
    .select({
      entryId: journalLines.entryId,
      side: journalLines.side,
      amount: journalLines.amount,
      entryDate: journalEntries.entryDate,
      slipNo: journalEntries.slipNo,
      description: journalEntries.description,
      lineDescription: journalLines.description,
      subAccountName: subAccounts.name,
      counterpartyName: counterparties.name,
      taxCategoryLabel: taxCategories.label,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
    .leftJoin(subAccounts, eq(journalLines.subAccountId, subAccounts.id))
    .leftJoin(counterparties, eq(journalLines.counterpartyId, counterparties.id))
    .leftJoin(taxCategories, eq(journalLines.taxCategoryId, taxCategories.id))
    .where(
      and(
        opts.lineCond,
        eq(journalEntries.fiscalYearId, fiscalYearId),
        eq(journalEntries.status, 'confirmed'),
        period?.to ? lte(journalEntries.entryDate, period.to) : undefined,
      ),
    )
    .orderBy(asc(journalEntries.entryDate), asc(journalLines.entryId), asc(journalLines.lineNo))
    .all()
  const from = period?.from ?? ''
  const myLines = lines.filter((l) => l.entryDate >= from)
  const change = (l: { side: string; amount: number }) => (l.side === normal ? l.amount : -l.amount)
  const openingBalance = yen(
    lines.filter((l) => l.entryDate < from).reduce((sum, l) => sum + change(l), opening as number),
  )

  const counterOf = resolveCounters(db, [...new Set(myLines.map((l) => l.entryId))])

  let running: number = openingBalance
  const rows: LedgerRow[] = myLines.map((l) => {
    const debit = l.side === 'debit' ? yen(l.amount) : yen(0)
    const credit = l.side === 'credit' ? yen(l.amount) : yen(0)
    running += change(l)
    const counter = counterOf(l.entryId, l.side as Side)
    return {
      entryId: l.entryId,
      entryDate: l.entryDate,
      slipNo: l.slipNo,
      description: l.lineDescription ?? l.description,
      subAccountName: l.subAccountName,
      counterAccount: counter.account,
      counterSubAccount: counter.sub,
      counterpartyName: l.counterpartyName,
      taxCategoryLabel: l.taxCategoryLabel,
      debit,
      credit,
      balance: yen(running),
    }
  })

  return { openingBalance, rows, closingBalance: yen(running) }
}

/** 総勘定元帳（1科目の時系列・累積残高）。開始残高を期首繰越として反映。 */
export function generalLedger(
  db: DataDb,
  fiscalYearId: number,
  accountId: number,
  period?: Period,
): GeneralLedger {
  const account = db.select().from(accounts).where(eq(accounts.id, accountId)).all()[0]
  if (!account) throw new Error(`account ${accountId} が見つかりません`)
  const normal = account.normalBalance as Side
  const conditions = {
    openingCond: eq(openingBalances.accountId, accountId),
    lineCond: eq(journalLines.accountId, accountId),
  }
  const openingSubs = db
    .select({ name: subAccounts.name })
    .from(openingBalances)
    .leftJoin(subAccounts, eq(openingBalances.subAccountId, subAccounts.id))
    .where(
      and(
        eq(openingBalances.fiscalYearId, fiscalYearId),
        conditions.openingCond,
        ne(openingBalances.amount, 0),
      ),
    )
    .all()
    .map((o) => o.name)
  return {
    accountId,
    accountName: account.name,
    normalBalance: normal,
    openingSubs,
    ...buildLedger(db, fiscalYearId, normal, conditions, period),
  }
}

// --- 補助元帳 --------------------------------------------------------------

/**
 * 補助元帳（F-BOK-2）。総勘定元帳を補助科目軸で分解した1補助科目の時系列・累積残高。
 * 残高の向き（normal_balance）は親勘定に従う。開始残高は sub_account 別の opening_balances を反映。
 */
export function subLedger(
  db: DataDb,
  fiscalYearId: number,
  subAccountId: number,
  period?: Period,
): SubLedger {
  const sub = db.select().from(subAccounts).where(eq(subAccounts.id, subAccountId)).all()[0]
  if (!sub) throw new Error(`補助科目 ${subAccountId} が見つかりません`)
  return ledgerPart(db, fiscalYearId, sub.accountId, sub, period)
}

/** 補助科目を付けずに入れた分だけの元帳。取引先を付け忘れた入金などを探すときに使う。 */
export const ledgerWithoutSub = (
  db: DataDb,
  fiscalYearId: number,
  accountId: number,
  period?: Period,
): SubLedger => ledgerPart(db, fiscalYearId, accountId, null, period)

function ledgerPart(
  db: DataDb,
  fiscalYearId: number,
  accountId: number,
  sub: { id: number; name: string } | null,
  period?: Period,
): SubLedger {
  const account = db.select().from(accounts).where(eq(accounts.id, accountId)).all()[0]
  if (!account) throw new Error(`勘定科目 ${accountId} が見つかりません`)
  const normal = account.normalBalance as Side
  const conditions = {
    openingCond: and(
      eq(openingBalances.accountId, accountId),
      sub ? eq(openingBalances.subAccountId, sub.id) : isNull(openingBalances.subAccountId),
    )!,
    lineCond: and(
      eq(journalLines.accountId, accountId),
      sub ? eq(journalLines.subAccountId, sub.id) : isNull(journalLines.subAccountId),
    )!,
  }
  return {
    subAccountId: sub?.id ?? null,
    subAccountName: sub?.name ?? NO_SUB_ACCOUNT,
    accountId,
    accountName: account.name,
    normalBalance: normal,
    ...buildLedger(db, fiscalYearId, normal, conditions, period),
  }
}
