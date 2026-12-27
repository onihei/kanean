import { and, eq, gte, inArray, lte, or, sql } from 'drizzle-orm'
import {
  type AccountBalanceRow,
  isDate,
  type Period,
  type ReportType,
  type Yen,
  yen,
} from '@kanean/shared'

export type { AccountBalanceRow, Period, ReportType }
import { accountBalance, type Side } from '@kanean/core'
import type { DataDb } from '../db/router.js'
import {
  accountCategories,
  accounts,
  journalEntries,
  journalLines,
  openingBalances,
  statementItems,
} from '../db/data/schema.js'

/**
 * 帳票（accounting-spec §9）。confirmed 仕訳＋開始残高を集計する。
 * - 試算表（合計残高試算表）: 全科目の借方合計・貸方合計・残高
 * - 総勘定元帳: 科目ごとに時系列で normal_balance 方向に累積
 * - 損益計算書 / 貸借対照表: section で集計、当期所得を連結
 * 金額は税込（accounting_method=tax_included 既定）。
 */

/** 集計する仕訳の範囲。画面で選ぶ期間のほかに、処理が作った仕訳を種類（source）で選べる。 */
export interface EntryRange extends Period {
  /** 期間の外の日付でも数える種類。決算の仕訳は期末の日付で入るので、年の途中どうしを比べるときに使う。 */
  including?: readonly string[]
  /** この種類の仕訳だけを数える（開始残高は入れない）。 */
  only?: readonly string[]
}

/** 期間の日付が実在し、from ≤ to の順か。不正なら throw（空の帳票を「取引なし」と読み違えないため）。 */
export function assertValidPeriod(period?: Period): void {
  const from = period?.from ?? null
  const to = period?.to ?? null
  for (const [label, date] of Object.entries({ from, to })) {
    if (date !== null && !isDate(date))
      throw new Error(`${label} ${date} は存在しない日付です（YYYY-MM-DD で指定してください）`)
  }
  if (from && to && from > to) throw new Error('from は to 以前の日付で指定してください')
}

export interface AccountMeta {
  accountId: number
  accountName: string
  normalBalance: Side
  sortOrder: number
  itemName: string
  categoryName: string
  /** 帳票での区分（shared の STATEMENT_SECTIONS のどれか）。 */
  section: string
  /** 区分の合計から差し引く科目か。 */
  contra: boolean
  reportType: ReportType
  statementLineCode: string | null
}

/** 残高が貸方に立つ区分。 */
const CREDIT_SECTIONS = new Set(['流動負債', '固定負債', '資本', '売上', 'その他'])

/**
 * 科目を帳票のどの区分に置くか。資本の借方科目（事業主貸）は資産の部に独立して置く
 * （資本に足すと貸借が合わなくなる）。区分の側と逆に残高が立つ科目は、合計から差し引く
 * （固定資産の減価償却累計額・流動資産の貸倒引当金・売上の売上値引・売上原価の仕入値引など）。
 */
function placement(section: string, normalBalance: Side): { section: string; contra: boolean } {
  const placed = section === '資本' && normalBalance === 'debit' ? '事業主貸' : section
  return { section: placed, contra: (normalBalance === 'credit') !== CREDIT_SECTIONS.has(placed) }
}

/** 区分の合計に加わる向きにそろえた額。集計の符号はここだけで決める。 */
export const signed = (row: { contra: boolean }, amount: number): Yen =>
  yen(row.contra ? -amount : amount)

/** 勘定科目メタ（report_type / section / 名称 / 並び順）を id 索引で取得。集計・帳票で共有。 */
export function accountMetaById(db: DataDb): Map<number, AccountMeta> {
  const meta = db
    .select({
      accountId: accounts.id,
      accountName: accounts.name,
      normalBalance: accounts.normalBalance,
      sortOrder: accounts.sortOrder,
      itemName: statementItems.name,
      categoryName: accountCategories.name,
      section: accountCategories.section,
      reportType: accountCategories.reportType,
      statementLineCode: statementItems.statementLineCode,
    })
    .from(accounts)
    .innerJoin(statementItems, eq(accounts.statementItemId, statementItems.id))
    .innerJoin(accountCategories, eq(statementItems.categoryId, accountCategories.id))
    .all()
  return new Map(
    meta.map((m) => {
      const normalBalance = m.normalBalance as Side
      return [
        m.accountId,
        {
          ...m,
          normalBalance,
          reportType: m.reportType as ReportType,
          ...placement(m.section, normalBalance),
        },
      ]
    }),
  )
}

/** 借方と貸方の合計。 */
export interface SideTotals {
  debit: number
  credit: number
}

/**
 * confirmed 仕訳明細＋開始残高を、科目と補助科目（なければ null）ごとに借貸集計する。
 * period 指定時は entry_date で絞る（仕訳は不可分なので貸借一致は保たれる）。
 * - from なし: 期首繰越（開始残高）を含む＝期首〜（to まで）の累計。
 * - from あり: 開始残高を含めない＝当該期間の発生高（月次/期間試算表）。
 */
export function totalsBySub(
  db: DataDb,
  fiscalYearId: number,
  period?: EntryRange,
): Map<number, Map<number | null, SideTotals>> {
  const from = period?.from ?? null
  const to = period?.to ?? null
  const totals = new Map<number, Map<number | null, SideTotals>>()
  const add = (
    rows: readonly {
      accountId: number
      subAccountId: number | null
      side: string
      amount: number
    }[],
  ) => {
    for (const { accountId, subAccountId, side, amount } of rows) {
      const subs = totals.get(accountId) ?? new Map<number | null, SideTotals>()
      const sum = subs.get(subAccountId) ?? { debit: 0, credit: 0 }
      sum[side === 'debit' ? 'debit' : 'credit'] += amount
      totals.set(accountId, subs.set(subAccountId, sum))
    }
  }
  if (!from && !period?.only)
    add(
      db.select().from(openingBalances).where(eq(openingBalances.fiscalYearId, fiscalYearId)).all(),
    )
  const dates = and(
    from ? gte(journalEntries.entryDate, from) : undefined,
    to ? lte(journalEntries.entryDate, to) : undefined,
  )
  add(
    db
      .select({
        accountId: journalLines.accountId,
        subAccountId: journalLines.subAccountId,
        side: journalLines.side,
        amount: sql<number>`sum(${journalLines.amount})`,
      })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
      .where(
        and(
          eq(journalEntries.fiscalYearId, fiscalYearId),
          eq(journalEntries.status, 'confirmed'),
          dates && period?.including
            ? or(dates, inArray(journalEntries.source, [...period.including]))
            : dates,
          period?.only && inArray(journalEntries.source, [...period.only]),
        ),
      )
      .groupBy(journalLines.accountId, journalLines.subAccountId, journalLines.side)
      .all(),
  )
  return totals
}

/** 補助科目に分けた合計を、科目の合計に畳む。 */
export const sumSides = (totals: Iterable<SideTotals>): SideTotals =>
  [...totals].reduce((sum, t) => ({ debit: sum.debit + t.debit, credit: sum.credit + t.credit }), {
    debit: 0,
    credit: 0,
  })

/** {@link totalsBySub} を科目ごとに畳み、科目メタと結合する。 */
export function accountAggregates(
  db: DataDb,
  fiscalYearId: number,
  period?: EntryRange,
): AccountBalanceRow[] {
  const totals = totalsBySub(db, fiscalYearId, period)
  if (totals.size === 0) return []
  const metaById = accountMetaById(db)
  return [...totals]
    .flatMap(([accountId, subs]): AccountBalanceRow[] => {
      const m = metaById.get(accountId)
      if (!m) return []
      const { debit, credit } = sumSides(subs.values())
      return [
        {
          ...accountColumns(m),
          totalDebit: yen(debit),
          totalCredit: yen(credit),
          balance: accountBalance(m.normalBalance, yen(debit), yen(credit)),
        },
      ]
    })
    .sort(byAccount)
}

/** 帳票の行に写す、科目の属性。 */
export const accountColumns = (m: AccountMeta) => ({
  accountId: m.accountId,
  accountName: m.accountName,
  reportType: m.reportType,
  section: m.section,
  categoryName: m.categoryName,
  itemName: m.itemName,
  normalBalance: m.normalBalance,
  contra: m.contra,
  sortOrder: m.sortOrder,
  lineCode: m.statementLineCode,
})

/** 科目の並び順。 */
export const byAccount = (
  x: { sortOrder: number; accountId: number },
  y: { sortOrder: number; accountId: number },
): number => x.sortOrder - y.sortOrder || x.accountId - y.accountId
