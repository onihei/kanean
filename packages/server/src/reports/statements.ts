import { and, eq, sql } from 'drizzle-orm'
import { accountBalance, type Side } from '@kanean/core'
import {
  type BalanceSheet,
  type BsRow,
  type BsSectionView,
  type MonthlyTrend,
  type PlSectionView,
  type ProfitAndLoss,
  type SectionRow,
  type TrendRow,
  type TrialBalance,
  type TrialBalanceRow,
  type Yen,
  yen,
  NO_SUB_ACCOUNT,
} from '@kanean/shared'

export type {
  BalanceSheet,
  BsSectionView,
  MonthlyTrend,
  PlSectionView,
  ProfitAndLoss,
  TrendRow,
  TrialBalance,
}
import type { DataDb } from '../db/router.js'
import { accounts, journalEntries, journalLines, subAccounts } from '../db/data/schema.js'
import { requireFiscalYear } from '../db/lookups.js'
import {
  accountAggregates,
  accountColumns,
  accountMetaById,
  assertValidPeriod,
  byAccount,
  signed,
  sumSides,
  totalsBySub,
  type AccountBalanceRow,
  type EntryRange,
  type Period,
  type SideTotals,
} from './base.js'

/** 財務諸表（試算表・損益計算書・貸借対照表・月次推移表）。reports.ts（B3=#116）から分割。 */

// --- 試算表 ----------------------------------------------------------------

const NOTHING: SideTotals = { debit: 0, credit: 0 }

/** 前の日（YYYY-MM-DD）。 */
function dayBefore(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - 1)
  return d.toISOString().slice(0, 10)
}

/**
 * 残高試算表（accounting-spec §9）。科目ごとに、期間の始まりの残高・期間中の借方と貸方・終わりの残高を出す。
 * period を省くと年度全体（始まりの残高＝前期繰越）。from だけ、to だけの指定もできる。
 */
export function trialBalance(db: DataDb, fiscalYearId: number, period?: Period): TrialBalance {
  assertValidPeriod(period)
  const fy = requireFiscalYear(db, fiscalYearId)
  const from = period?.from || fy.startDate
  const before = totalsBySub(db, fiscalYearId, { to: dayBefore(from) })
  const during = totalsBySub(db, fiscalYearId, { from, to: period?.to })
  const meta = accountMetaById(db)
  const subs = new Map(
    db
      .select()
      .from(subAccounts)
      .all()
      .map((s) => [s.id, s]),
  )
  /** 始まりの残高・動き・終わりの残高。 */
  const amounts = (normal: Side, opening: SideTotals = NOTHING, moved: SideTotals = NOTHING) => {
    const start = accountBalance(normal, yen(opening.debit), yen(opening.credit))
    return {
      opening: start,
      debit: yen(moved.debit),
      credit: yen(moved.credit),
      balance: yen(start + accountBalance(normal, yen(moved.debit), yen(moved.credit))),
    }
  }
  const rows = [...new Set([...before.keys(), ...during.keys()])]
    .flatMap((accountId): TrialBalanceRow[] => {
      const m = meta.get(accountId)
      if (!m) return []
      const opening = before.get(accountId) ?? new Map<number | null, SideTotals>()
      const moved = during.get(accountId) ?? new Map<number | null, SideTotals>()
      const used = [...new Set([...opening.keys(), ...moved.keys()])]
      const order = (id: number | null) => (id === null ? Infinity : (subs.get(id)?.sortOrder ?? 0))
      return [
        {
          ...accountColumns(m),
          ...amounts(m.normalBalance, sumSides(opening.values()), sumSides(moved.values())),
          subs: used.every((id) => id === null)
            ? []
            : used
                .sort((a, b) => order(a) - order(b) || (a ?? 0) - (b ?? 0))
                .map((id) => ({
                  subAccountId: id,
                  name: id === null ? NO_SUB_ACCOUNT : (subs.get(id)?.name ?? ''),
                  ...amounts(m.normalBalance, opening.get(id), moved.get(id)),
                })),
        },
      ]
    })
    .sort(byAccount)

  const totalDebit = yen(rows.reduce((s, r) => s + r.debit, 0))
  const totalCredit = yen(rows.reduce((s, r) => s + r.credit, 0))
  const carried = sumSides(
    [...totalsBySub(db, fiscalYearId, { to: dayBefore(fy.startDate) }).values()].flatMap((t) => [
      ...t.values(),
    ]),
  )
  return {
    rows,
    totalDebit,
    totalCredit,
    balanced: totalDebit === totalCredit,
    openingDifference: yen(carried.debit - carried.credit),
  }
}

// --- 損益計算書 ------------------------------------------------------------

/** 損益の1区分。区分から差し引く科目（期末商品棚卸高・値引や返品）は、マイナスで足す。 */
function plSection(rows: AccountBalanceRow[], section: string): PlSectionView {
  const own = rows
    .filter((r) => r.section === section)
    .map((r): SectionRow => ({ ...r, amount: signed(r, r.balance) }))
  return { section, rows: own, total: sumOf(own, 'amount') }
}

/**
 * 損益計算書（PL科目を section で集計し当期所得を算出）。
 * 控除前所得金額㊸ = 売上総利益 − 経費 + 繰戻額等（その他）。
 * 繰戻額等（貸倒引当金戻入）は収益側で所得に加算する（様式 ㊸ の構成要素・form-mapping §1.1）。
 * period を指定すると、その期間の発生額だけを集計する。
 */
export function profitAndLoss(
  db: DataDb,
  fiscalYearId: number,
  period?: EntryRange,
): ProfitAndLoss {
  assertValidPeriod(period)
  const pl = accountAggregates(db, fiscalYearId, period).filter((r) => r.reportType === 'PL')
  const sales = plSection(pl, '売上')
  const costOfSales = plSection(pl, '売上原価')
  const expenses = plSection(pl, '経費')
  const otherIncome = plSection(pl, 'その他')
  const grossProfit = yen(sales.total - costOfSales.total)
  const netIncome = yen(grossProfit - expenses.total + otherIncome.total)
  return { sales, costOfSales, expenses, otherIncome, grossProfit, netIncome }
}

// --- 貸借対照表 ------------------------------------------------------------

/**
 * 貸借対照表（BS科目を区分で集計し、資本の部に当期所得を連結）。期首と、to の日（省略時は期末）の残高を並べる。
 */
export function balanceSheet(db: DataDb, fiscalYearId: number, to?: string | null): BalanceSheet {
  const rows = trialBalance(db, fiscalYearId, { to }).rows.filter((r) => r.reportType === 'BS')
  const netIncome = profitAndLoss(db, fiscalYearId, { to }).netIncome
  const part = (...sections: string[]): BsSectionView[] =>
    sections.flatMap((section) => {
      // 期中の動きと補助科目ごとの内訳は、試算表で見る。
      const own = rows
        .filter((r) => r.section === section)
        .map(({ debit: _debit, credit: _credit, subs: _subs, ...r }): BsRow => ({
          ...r,
          amount: signed(r, r.balance),
          opening: signed(r, r.opening),
        }))
      if (own.length === 0) return []
      return [{ section, rows: own, total: sumOf(own, 'amount'), opening: sumOf(own, 'opening') }]
    })
  const assets = part('流動資産', '固定資産', '繰延資産', '事業主貸')
  const liabilities = part('流動負債', '固定負債')
  const equity = part('資本')
  const totalAssets = sumOf(assets, 'total')
  const totalLiabilities = sumOf(liabilities, 'total')
  const totalEquity = yen(sumOf(equity, 'total') + netIncome)
  return {
    assets,
    liabilities,
    equity,
    totalAssets,
    totalLiabilities,
    totalEquity,
    netIncome,
    balanced: totalAssets === yen(totalLiabilities + totalEquity),
  }
}

const sumOf = <K extends string>(rows: readonly Record<K, number>[], key: K): Yen =>
  yen(rows.reduce((s, r) => s + r[key], 0))

// --- 月次推移表 ------------------------------------------------------------

/** start〜end（YYYY-MM-DD）が跨る月を YYYY-MM の昇順で列挙（最大120ヶ月で打切）。 */
function monthsBetween(startDate: string, endDate: string): string[] {
  const months: string[] = []
  let y = Number(startDate.slice(0, 4))
  let m = Number(startDate.slice(5, 7))
  const end = endDate.slice(0, 7)
  for (let i = 0; i < 120; i++) {
    const ym = `${y}-${String(m).padStart(2, '0')}`
    months.push(ym)
    if (ym >= end) break
    m++
    if (m > 12) {
      m = 1
      y++
    }
  }
  return months
}

/** 期末の家事按分の仕訳（借方 事業主貸 / 貸方 経費）の額。 */
function householdShare(db: DataDb, fiscalYearId: number): Yen {
  const [{ total }] = db
    .select({ total: sql<number>`coalesce(sum(${journalLines.amount}), 0)` })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
    .innerJoin(accounts, eq(journalLines.accountId, accounts.id))
    .where(
      and(
        eq(journalEntries.fiscalYearId, fiscalYearId),
        eq(journalEntries.source, 'proration'),
        eq(accounts.name, '事業主貸'),
      ),
    )
    .all()
  return yen(total)
}

/**
 * 月次推移表（推移表 月×科目 / roadmap Phase2）。確定済みの仕訳を取引日の月で集計する。
 * 損益の科目は月ごとの発生額、貸借の科目は開始残高から積み上げた月末の残高。
 */
export function monthlyTrend(db: DataDb, fiscalYearId: number): MonthlyTrend {
  const fy = requireFiscalYear(db, fiscalYearId)
  const months = monthsBetween(fy.startDate, fy.endDate)
  const moves = db
    .select({
      accountId: journalLines.accountId,
      side: journalLines.side,
      month: sql<string>`substr(${journalEntries.entryDate}, 1, 7)`,
      amount: sql<number>`sum(${journalLines.amount})`,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
    .where(
      and(eq(journalEntries.fiscalYearId, fiscalYearId), eq(journalEntries.status, 'confirmed')),
    )
    .groupBy(journalLines.accountId, journalLines.side, sql`3`)
    .all()
  const net = new Map<string, number>() // `${accountId} ${month}` → 借方 − 貸方
  for (const m of moves) {
    const key = `${m.accountId} ${m.month}`
    net.set(key, (net.get(key) ?? 0) + (m.side === 'debit' ? m.amount : -m.amount))
  }

  const rows = trialBalance(db, fiscalYearId).rows.map((r): TrendRow => {
    const isBs = r.reportType === 'BS'
    let running: number = isBs ? r.opening : 0
    const monthly = months.map((month) => {
      const moved =
        (net.get(`${r.accountId} ${month}`) ?? 0) * (r.normalBalance === 'debit' ? 1 : -1)
      running += moved
      return signed(r, isBs ? running : moved)
    })
    return {
      accountId: r.accountId,
      accountName: r.accountName,
      reportType: r.reportType,
      section: r.section,
      contra: r.contra,
      opening: signed(r, isBs ? r.opening : 0),
      monthly,
      total: signed(r, r.balance),
    }
  })
  const lastMonth = moves.reduce<string | null>(
    (last, m) => (last === null || m.month > last ? m.month : last),
    null,
  )
  return { months, rows, lastMonth, household: householdShare(db, fiscalYearId) }
}
