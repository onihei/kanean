import { desc, eq, lt } from 'drizzle-orm'
import {
  type CompareCell,
  type ComparativeBalanceSheet,
  type ComparativeBsSection,
  type ComparativePlSection,
  type ComparativeProfitAndLoss,
  type ComparativeRow,
  type ComparativeSubRow,
  type ComparativeTrialBalance,
  type SectionRow,
  type TaxExcludedPlSection,
  type TrialBalanceRow,
  compareCell,
  NO_SUB_ACCOUNT,
} from '@kanean/shared'

export type {
  CompareCell,
  ComparativeBalanceSheet,
  ComparativeBsSection,
  ComparativePlSection,
  ComparativeProfitAndLoss,
  ComparativeRow,
  ComparativeTrialBalance,
}
import type { DataDb } from '../db/router.js'
import { fiscalYears } from '../db/data/schema.js'
import { accountMetaById, signed, type AccountBalanceRow, type Period } from './base.js'
import {
  balanceSheet,
  profitAndLoss,
  trialBalance,
  type BsSectionView,
  type PlSectionView,
} from './statements.js'
import { taxExcludedProfitAndLoss } from './taxSummaries.js'

/**
 * 前期比較（比較試算表・比較PL・比較BS）。reports.ts（B3=#116）から分割。
 * base・statements・taxSummaries にだけ依存する＝バレル（reports.ts）を介さないので循環しない。
 */

// --- 前期比較（複数年度比較） -----------------------------------------------

/**
 * 前期年度を解決：当期 start_date より前に始まる年度のうち start_date 最大のもの。
 * 初年度（前がなければ）null。ISO 日付（YYYY-MM-DD）の辞書順＝時系列順。
 */
export function priorFiscalYearId(db: DataDb, fiscalYearId: number): number | null {
  const cur = db.select().from(fiscalYears).where(eq(fiscalYears.id, fiscalYearId)).all()[0]
  if (!cur) return null
  const prior = db
    .select({ id: fiscalYears.id })
    .from(fiscalYears)
    .where(lt(fiscalYears.startDate, cur.startDate))
    .orderBy(desc(fiscalYears.startDate))
    .limit(1)
    .all()[0]
  return prior?.id ?? null
}

/** 期間を、比べる年度の同じ月日へずらす。月末は月末に合わせる（2月末の28日・29日をそろえる）。 */
export function samePeriodOf(
  db: DataDb,
  period: Period | undefined,
  fiscalYearId: number,
  priorFyId: number,
): Period {
  const yearOf = (id: number) =>
    Number(
      db.select().from(fiscalYears).where(eq(fiscalYears.id, id)).all()[0].startDate.slice(0, 4),
    )
  const years = yearOf(priorFyId) - yearOf(fiscalYearId)
  const shift = (iso: string | null | undefined): string | null => {
    if (!iso) return null
    const [y, m, d] = iso.split('-').map(Number)
    const lastDay = (year: number) => new Date(Date.UTC(year, m, 0)).getUTCDate()
    const day = d === lastDay(y) ? lastDay(y + years) : Math.min(d, lastDay(y + years))
    return `${y + years}-${iso.slice(5, 7)}-${String(day).padStart(2, '0')}`
  }
  return { from: shift(period?.from), to: shift(period?.to) }
}

type ValueRow = Pick<
  AccountBalanceRow,
  'accountId' | 'accountName' | 'section' | 'contra' | 'sortOrder'
> & { value: number }

/** 当期と前期の行を科目で突合し、科目表の順の比較行へ。 */
function mergeRows(cur: ValueRow[], pri: ValueRow[]): ComparativeRow[] {
  const m = new Map<number, { row: ValueRow; cur: number; pri: number }>()
  for (const row of cur) m.set(row.accountId, { row, cur: row.value, pri: 0 })
  for (const row of pri) {
    const both = m.get(row.accountId)
    if (both) both.pri = row.value
    else m.set(row.accountId, { row, cur: 0, pri: row.value })
  }
  return [...m.values()]
    .sort((a, b) => a.row.sortOrder - b.row.sortOrder || a.row.accountId - b.row.accountId)
    .map(({ row: { accountId, accountName, section, contra }, cur, pri }) => ({
      accountId,
      accountName,
      section,
      contra,
      ...compareCell(cur, pri),
    }))
}

/** 補助科目ごとの内訳を突合する。片方の年だけ補助科目を使っていれば、使っていない年は全部を「補助科目なし」とみる。 */
function mergeSubs(cur?: TrialBalanceRow, pri?: TrialBalanceRow): ComparativeSubRow[] {
  if (!cur?.subs.length && !pri?.subs.length) return []
  const [now, then] = [cur, pri].map(
    (r) =>
      new Map(
        r &&
          (r.subs.length > 0
            ? r.subs
            : [{ subAccountId: null, name: NO_SUB_ACCOUNT, balance: r.balance }]
          ).map((s) => [s.subAccountId, { name: s.name, value: signed(r, s.balance) }]),
      ),
  )
  return [...new Set([...now.keys(), ...then.keys()])]
    .sort((a, b) => Number(a === null) - Number(b === null))
    .map((id) => ({
      subAccountId: id,
      name: (now.get(id) ?? then.get(id))!.name,
      ...compareCell(now.get(id)?.value ?? 0, then.get(id)?.value ?? 0),
    }))
}

const balances = (rows: TrialBalanceRow[] | undefined): ValueRow[] =>
  (rows ?? []).map((r) => ({ ...r, value: signed(r, r.balance) }))
const amounts = (rows: SectionRow[] | undefined): ValueRow[] =>
  (rows ?? []).map((r) => ({ ...r, value: r.amount }))

// 比較試算表 ------------------------------------------------------------------

/** 比較試算表（科目別残高の当期/前期/増減）。period を指定すると、前期も同じ月日の範囲で集計する（以下同じ）。 */
export function comparativeTrialBalance(
  db: DataDb,
  fiscalYearId: number,
  priorFyId: number | null,
  period?: Period,
): ComparativeTrialBalance {
  const cur = trialBalance(db, fiscalYearId, period)
  const pri =
    priorFyId != null
      ? trialBalance(db, priorFyId, samePeriodOf(db, period, fiscalYearId, priorFyId))
      : null
  const [now, then] = [cur, pri].map((tb) => new Map(tb?.rows.map((r) => [r.accountId, r])))
  return {
    hasPrior: pri != null,
    rows: mergeRows(balances(cur.rows), balances(pri?.rows)).map((r) => ({
      ...r,
      subs: mergeSubs(now.get(r.accountId), then.get(r.accountId)),
    })),
    totalDebit: compareCell(cur.totalDebit, pri?.totalDebit ?? 0),
    totalCredit: compareCell(cur.totalCredit, pri?.totalCredit ?? 0),
  }
}

// 比較損益計算書 --------------------------------------------------------------

/** 比べる損益計算書の1区分。 */
interface PlFigures {
  section: string
  rows: ValueRow[]
  total: number
}
type PlSectionKey = 'sales' | 'costOfSales' | 'expenses' | 'otherIncome'
type PlToCompare = Record<PlSectionKey, PlFigures> & { grossProfit: number; netIncome: number }

function taxIncludedPl(db: DataDb, fiscalYearId: number, period?: Period): PlToCompare {
  const pl = profitAndLoss(db, fiscalYearId, period)
  const figures = ({ section, rows, total }: PlSectionView): PlFigures => ({
    section,
    rows: amounts(rows),
    total,
  })
  return {
    ...pl,
    sales: figures(pl.sales),
    costOfSales: figures(pl.costOfSales),
    expenses: figures(pl.expenses),
    otherIncome: figures(pl.otherIncome),
  }
}

function taxExcludedPl(db: DataDb, fiscalYearId: number, period?: Period): PlToCompare {
  const pl = taxExcludedProfitAndLoss(db, fiscalYearId, period)
  const meta = accountMetaById(db)
  const figures = ({ section, rows, net }: TaxExcludedPlSection): PlFigures => ({
    section,
    rows: rows.map((r) => ({ ...meta.get(r.accountId)!, value: r.net })),
    total: net,
  })
  return {
    sales: figures(pl.sales),
    costOfSales: figures(pl.costOfSales),
    expenses: figures(pl.expenses),
    otherIncome: figures(pl.otherIncome),
    grossProfit: pl.grossProfitNet,
    netIncome: pl.netIncomeNet,
  }
}

/** 比較損益計算書（売上/原価/経費の科目別＋総利益・当期所得の当期/前期/増減）。taxExcluded なら、どちらの年も消費税を抜いた額で比べる。 */
export function comparativeProfitAndLoss(
  db: DataDb,
  fiscalYearId: number,
  priorFyId: number | null,
  period?: Period,
  taxExcluded = false,
): ComparativeProfitAndLoss {
  const read = taxExcluded ? taxExcludedPl : taxIncludedPl
  const cur = read(db, fiscalYearId, period)
  const pri =
    priorFyId != null
      ? read(db, priorFyId, samePeriodOf(db, period, fiscalYearId, priorFyId))
      : null
  const section = (key: PlSectionKey): ComparativePlSection => ({
    section: cur[key].section,
    rows: mergeRows(cur[key].rows, pri?.[key].rows ?? []),
    total: compareCell(cur[key].total, pri?.[key].total ?? 0),
  })
  return {
    hasPrior: pri != null,
    sales: section('sales'),
    costOfSales: section('costOfSales'),
    expenses: section('expenses'),
    otherIncome: section('otherIncome'),
    grossProfit: compareCell(cur.grossProfit, pri?.grossProfit ?? 0),
    netIncome: compareCell(cur.netIncome, pri?.netIncome ?? 0),
  }
}

// 比較貸借対照表 --------------------------------------------------------------

/** BS の section 配列を section 名で突合（当期側の順序を保ち、前期のみの section は末尾へ追加）。 */
function mergeBsSections(cur: BsSectionView[], pri: BsSectionView[]): ComparativeBsSection[] {
  const priBySection = new Map(pri.map((s) => [s.section, s]))
  const seen = new Set<string>()
  const out: ComparativeBsSection[] = []
  for (const s of cur) {
    seen.add(s.section)
    const p = priBySection.get(s.section)
    out.push({
      section: s.section,
      rows: mergeRows(amounts(s.rows), amounts(p?.rows)),
      total: compareCell(s.total, p?.total ?? 0),
    })
  }
  for (const s of pri) {
    if (seen.has(s.section)) continue
    out.push({
      section: s.section,
      rows: mergeRows([], amounts(s.rows)),
      total: compareCell(0, s.total),
    })
  }
  return out
}

/** 比較貸借対照表（資産/負債/資本の科目別＋各合計・当期所得の当期/前期/増減）。period の終わりの日の残高で比べる。 */
export function comparativeBalanceSheet(
  db: DataDb,
  fiscalYearId: number,
  priorFyId: number | null,
  period?: Period,
): ComparativeBalanceSheet {
  const cur = balanceSheet(db, fiscalYearId, period?.to)
  const pri =
    priorFyId != null
      ? balanceSheet(db, priorFyId, samePeriodOf(db, period, fiscalYearId, priorFyId).to)
      : null
  return {
    hasPrior: pri != null,
    assets: mergeBsSections(cur.assets, pri?.assets ?? []),
    liabilities: mergeBsSections(cur.liabilities, pri?.liabilities ?? []),
    equity: mergeBsSections(cur.equity, pri?.equity ?? []),
    totalAssets: compareCell(cur.totalAssets, pri?.totalAssets ?? 0),
    totalLiabilities: compareCell(cur.totalLiabilities, pri?.totalLiabilities ?? 0),
    totalEquity: compareCell(cur.totalEquity, pri?.totalEquity ?? 0),
    netIncome: compareCell(cur.netIncome, pri?.netIncome ?? 0),
  }
}
