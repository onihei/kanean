import { compareCell, NO_SUB_ID, STATEMENT_SECTIONS } from '@kanean/shared'
import type { ChartSeries } from '../ui/Chart.js'
import type {
  BalanceSheet,
  CompareCell,
  ComparativeBalanceSheet,
  ComparativeProfitAndLoss,
  ComparativeTrialBalance,
  DepartmentProfitAndLoss,
  DepartmentTrialBalance,
  MonthlyTrend,
  ProfitAndLoss,
  TaxExcludedProfitAndLoss,
  TrialBalance,
} from '../api.js'

/** 帳票の値を、表の行（見出し・科目・計・差引・締め）に並べる。金額の集計はサーバがし、ここでは区分の計だけを足す。 */

/** 1行の列の値。null は空欄。 */
export type Values = readonly (number | null)[]

export interface StatementLine {
  /** section=区分の見出し / account=科目 / part=科目の内訳（補助科目） / subtotal=区分の計 / result=差引して出る行 / total=締めの行 / filler=余白 */
  kind: 'section' | 'account' | 'part' | 'subtotal' | 'result' | 'total' | 'filler'
  label: string
  accountId?: number
  /** 補助科目の行で、その id（付けていない分は {@link NO_SUB_ID}）。 */
  subAccountId?: number
  /** もともと差し引く科目（減価償却累計額など）。マイナスでもおかしくない。 */
  contra?: boolean
  values?: Values
  /** 話の変わる行（貸借の科目から損益の科目、資産から負債）。紙で1枚に収まらないときは、ここから次のページにする。 */
  turn?: boolean
}

interface AccountValues {
  accountId: number
  accountName: string
  contra?: boolean
  values: Values
  /** 補助科目ごとの内訳。出すときだけ渡す。 */
  subs?: readonly { subAccountId: number | null; name: string; values: Values }[]
}
interface Section {
  rows: readonly AccountValues[]
  total: Values
}

/** 所得の行の名前。青色申告特別控除を引く前の額であることを添える。 */
const INCOME_LABEL = '所得金額（青色申告特別控除前）'
const BS_INCOME_LABEL = '控除前の所得金額'
/** 列の多い表で使う短い名前。 */
const SHORT_INCOME_LABEL = '所得金額'

const partLines = ({ accountId, contra, subs = [] }: AccountValues): StatementLine[] =>
  subs.map((s) => ({
    kind: 'part',
    label: s.name,
    accountId,
    subAccountId: s.subAccountId ?? NO_SUB_ID,
    contra,
    values: s.values,
  }))

const accountLines = (rows: readonly AccountValues[]): StatementLine[] =>
  rows.flatMap((r) => [
    {
      kind: 'account',
      label: r.accountName,
      accountId: r.accountId,
      contra: r.contra,
      values: r.values,
    },
    ...partLines(r),
  ])

/** 見出し・科目・計。区分と同じ名前の科目だけの区分（事業主貸）は、1行で足りる。 */
const block = (title: string, section: Section, totalLabel = `${title} 計`): StatementLine[] => {
  const only = section.rows.length === 1 ? section.rows[0] : null
  if (only?.accountName === title)
    return [
      { kind: 'subtotal', label: title, accountId: only.accountId, values: only.values },
      ...partLines(only),
    ]
  return [
    { kind: 'section', label: title },
    ...accountLines(section.rows),
    { kind: 'subtotal', label: totalLabel, values: section.total },
  ]
}

const addUp = (rows: readonly Values[], width: number): number[] =>
  Array.from({ length: width }, (_, i) => rows.reduce((s, r) => s + (r[i] ?? 0), 0))

/** 百分率（小数1桁）。元が0なら空欄。 */
const percent = (part: number, whole: number): number | null =>
  whole === 0 ? null : Math.round((part / whole) * 1000) / 10

/** 損益計算書の形。使っていない売上原価・繰戻額等の区分は出さない。 */
function incomeStatement(s: {
  sales: Section
  costOfSales: Section
  expenses: Section
  otherIncome: Section
  grossProfit: Values
  netIncome: Values
  incomeLabel?: string
}): StatementLine[] {
  const cost = s.costOfSales.rows.length > 0
  return [
    ...block('売上（収入）金額', s.sales, '売上 計'),
    ...(cost
      ? [
          ...block('売上原価', s.costOfSales, '差引原価'),
          { kind: 'result', label: '売上総利益', values: s.grossProfit } as const,
        ]
      : []),
    ...block('経費', s.expenses),
    ...(s.otherIncome.rows.length > 0 ? block('繰戻額等', s.otherIncome) : []),
    { kind: 'total', label: s.incomeLabel ?? INCOME_LABEL, values: s.netIncome },
  ]
}

/** 損益計算書。列: 金額・売上に対する割合。 */
export function plLines(pl: ProfitAndLoss): StatementLine[] {
  const values = (n: number): Values => [n, percent(n, pl.sales.total)]
  const section = (s: ProfitAndLoss['sales']): Section => ({
    rows: s.rows.map((r) => ({ ...r, values: values(r.amount) })),
    total: values(s.total),
  })
  return incomeStatement({
    sales: section(pl.sales),
    costOfSales: section(pl.costOfSales),
    expenses: section(pl.expenses),
    otherIncome: section(pl.otherIncome),
    grossProfit: values(pl.grossProfit),
    netIncome: values(pl.netIncome),
  })
}

/** 税抜の損益計算書。列: 税込・消費税・税抜。 */
export function taxExcludedPlLines(pl: TaxExcludedProfitAndLoss): StatementLine[] {
  const values = (r: { gross: number; tax: number; net: number }): Values => [r.gross, r.tax, r.net]
  const section = (s: TaxExcludedProfitAndLoss['sales']): Section => ({
    rows: s.rows.map((r) => ({ ...r, values: values(r) })),
    total: values(s),
  })
  const difference = (gross: number, net: number): Values => [gross, gross - net, net]
  return incomeStatement({
    sales: section(pl.sales),
    costOfSales: section(pl.costOfSales),
    expenses: section(pl.expenses),
    otherIncome: section(pl.otherIncome),
    grossProfit: difference(pl.grossProfitGross, pl.grossProfitNet),
    netIncome: difference(pl.netIncomeGross, pl.netIncomeNet),
  })
}

/** 比べる列: 当年・前年・増減・増減率。 */
const compared = (c: CompareCell): Values => [c.current, c.prior, c.delta, c.deltaPct]
const comparedSection = (s: ComparativeProfitAndLoss['sales']): Section => ({
  rows: s.rows.map((r) => ({ ...r, values: compared(r) })),
  total: compared(s.total),
})

export const comparePlLines = (pl: ComparativeProfitAndLoss): StatementLine[] =>
  incomeStatement({
    sales: comparedSection(pl.sales),
    costOfSales: comparedSection(pl.costOfSales),
    expenses: comparedSection(pl.expenses),
    otherIncome: comparedSection(pl.otherIncome),
    grossProfit: compared(pl.grossProfit),
    netIncome: compared(pl.netIncome),
  })

/** 部門別の損益計算書。列: 各部門・合計。 */
export function departmentPlLines(pl: DepartmentProfitAndLoss): StatementLine[] {
  const section = (s: DepartmentProfitAndLoss['sales']): Section => ({
    rows: s.rows.map((r) => ({ ...r, values: [...r.byDept, r.total] })),
    total: [...s.totalByDept, s.total],
  })
  return incomeStatement({
    sales: section(pl.sales),
    costOfSales: section(pl.costOfSales),
    expenses: section(pl.expenses),
    otherIncome: section(pl.otherIncome),
    grossProfit: [...pl.grossProfitByDept, pl.grossProfit],
    netIncome: [...pl.netIncomeByDept, pl.netIncome],
    incomeLabel: SHORT_INCOME_LABEL,
  })
}

/** 貸借対照表の左右。列: 期首・期末・構成比（資産の合計に対する割合）。 */
export function bsLines(bs: BalanceSheet): {
  assets: StatementLine[]
  liabilities: StatementLine[]
} {
  const values = (opening: number, closing: number): Values => [
    opening,
    closing,
    percent(closing, bs.totalAssets),
  ]
  const blocks = (sections: BalanceSheet['assets']): StatementLine[] =>
    sections.flatMap((s) =>
      block(s.section, {
        rows: s.rows.map((r) => ({ ...r, values: values(r.opening, r.amount) })),
        total: values(s.opening, s.total),
      }),
    )
  const opening = (sections: BalanceSheet['assets']) => sections.reduce((t, s) => t + s.opening, 0)
  return {
    assets: [
      ...blocks(bs.assets),
      { kind: 'total', label: '資産 合計', values: values(opening(bs.assets), bs.totalAssets) },
    ],
    liabilities: [
      ...blocks(bs.liabilities),
      ...blocks(bs.equity),
      { kind: 'result', label: BS_INCOME_LABEL, values: values(0, bs.netIncome) },
      {
        kind: 'total',
        label: '負債・資本 合計',
        values: values(
          opening(bs.liabilities) + opening(bs.equity),
          bs.totalLiabilities + bs.totalEquity,
        ),
      },
    ],
  }
}

export function compareBsLines(bs: ComparativeBalanceSheet): {
  assets: StatementLine[]
  liabilities: StatementLine[]
} {
  const blocks = (sections: ComparativeBalanceSheet['assets']): StatementLine[] =>
    sections.flatMap((s) =>
      block(s.section, {
        rows: s.rows.map((r) => ({ ...r, values: compared(r) })),
        total: compared(s.total),
      }),
    )
  const both = compareCell(
    bs.totalLiabilities.current + bs.totalEquity.current,
    bs.totalLiabilities.prior + bs.totalEquity.prior,
  )
  return {
    assets: [
      ...blocks(bs.assets),
      { kind: 'total', label: '資産 合計', values: compared(bs.totalAssets) },
    ],
    liabilities: [
      ...blocks(bs.liabilities),
      ...blocks(bs.equity),
      { kind: 'result', label: BS_INCOME_LABEL, values: compared(bs.netIncome) },
      { kind: 'total', label: '負債・資本 合計', values: compared(both) },
    ],
  }
}

/** 科目の行を区分ごとに束ね、貸借と損益の順に並べる。行の値は区分に足せる符号になっていること。 */
function bySection<T extends { section: string }>(rows: readonly T[]): Map<string, T[]> {
  return new Map(
    STATEMENT_SECTIONS.map(
      (s) => [s as string, rows.filter((r) => r.section === s)] as const,
    ).filter(([, own]) => own.length > 0),
  )
}
const ASSET_SIDE = ['流動資産', '固定資産', '繰延資産', '事業主貸']
const LIABILITY_SIDE = ['流動負債', '固定負債', '資本']
const PL_SECTIONS = ['売上', '売上原価', '経費', 'その他']
const turned = ([first, ...rest]: StatementLine[]): StatementLine[] =>
  first ? [{ ...first, turn: true }, ...rest] : []

/**
 * 残高試算表。列: 期間の始まりの残高・借方・貸方・残高・構成比（貸借は資産の合計、損益は売上に対する割合）。
 * @param withSubs 科目の下に、補助科目ごとの内訳を並べる。
 */
export function trialLines(tb: TrialBalance, withSubs = false): StatementLine[] {
  const rows = tb.rows.map((r) => {
    const values = (v: { opening: number; debit: number; credit: number; balance: number }) => [
      r.contra ? -v.opening : v.opening,
      v.debit,
      v.credit,
      r.contra ? -v.balance : v.balance,
    ]
    return {
      ...r,
      values: values(r),
      subs: withSubs ? r.subs.map((s) => ({ ...s, values: values(s) })) : [],
    }
  })
  const groups = bySection(rows)
  const sum = (sections: readonly string[]): number[] =>
    addUp(
      sections.flatMap((s) => groups.get(s) ?? []).map((r) => r.values),
      4,
    )
  const assets = sum(ASSET_SIDE)
  const sales = sum(['売上'])
  // 所得 = 売上 − 売上原価 − 経費 + 繰戻額等。始まりの残高と残高の列だけに意味がある。
  const cost = sum(['売上原価', '経費'])
  const other = sum(['その他'])
  const income = [sales[0] - cost[0] + other[0], null, null, sales[3] - cost[3] + other[3]] as const
  const capital = sum(LIABILITY_SIDE)

  const withRatio = (values: Values, whole: number): Values => [
    ...values,
    percent(values[3] ?? 0, whole),
  ]
  const blocks = (sections: readonly string[], whole: number): StatementLine[] =>
    sections.flatMap((s) => {
      const own = groups.get(s)
      const rated = <T extends { values: Values }>(r: T): T => ({
        ...r,
        values: withRatio(r.values, whole),
      })
      return own
        ? block(s, {
            rows: own.map((r) => ({ ...rated(r), subs: r.subs.map(rated) })),
            total: withRatio(sum([s]), whole),
          })
        : []
    })
  return [
    ...blocks(ASSET_SIDE, assets[3]),
    { kind: 'result', label: '資産 合計', values: withRatio(assets, assets[3]) },
    ...blocks(LIABILITY_SIDE, assets[3]),
    { kind: 'subtotal', label: INCOME_LABEL, values: withRatio(income, assets[3]) },
    {
      kind: 'result',
      label: '負債・資本 合計',
      values: withRatio(
        [capital[0] + income[0], capital[1], capital[2], capital[3] + income[3]],
        assets[3],
      ),
    },
    ...turned(blocks(PL_SECTIONS, sales[3])),
    { kind: 'result', label: INCOME_LABEL, values: withRatio(income, sales[3]) },
    {
      kind: 'total',
      label: '借方・貸方 合計',
      values: [null, tb.totalDebit, tb.totalCredit, null, null],
    },
  ]
}

export function compareTrialLines(tb: ComparativeTrialBalance, withSubs = false): StatementLine[] {
  const groups = bySection(tb.rows)
  const total = (sections: readonly string[]): CompareCell => {
    const own = sections.flatMap((s) => groups.get(s) ?? [])
    return compareCell(
      own.reduce((t, r) => t + r.current, 0),
      own.reduce((t, r) => t + r.prior, 0),
    )
  }
  const blocks = (sections: readonly string[]): StatementLine[] =>
    sections.flatMap((s) => {
      const own = groups.get(s)
      const rows = own?.map((r) => ({
        ...r,
        values: compared(r),
        subs: withSubs ? r.subs.map((sub) => ({ ...sub, values: compared(sub) })) : [],
      }))
      return rows ? block(s, { rows, total: compared(total([s])) }) : []
    })
  const plus = total(['売上', 'その他'])
  const minus = total(['売上原価', '経費'])
  return [
    ...blocks(ASSET_SIDE),
    { kind: 'result', label: '資産 合計', values: compared(total(ASSET_SIDE)) },
    ...blocks(LIABILITY_SIDE),
    ...turned(blocks(PL_SECTIONS)),
    {
      kind: 'total',
      label: INCOME_LABEL,
      values: compared(compareCell(plus.current - minus.current, plus.prior - minus.prior)),
    },
  ]
}

/** 部門別の試算表（期中の動きだけ）。列: 各部門・合計。 */
export function departmentTrialLines(tb: DepartmentTrialBalance): StatementLine[] {
  const width = tb.departments.length + 1
  const groups = bySection(tb.rows)
  const firstPl = PL_SECTIONS.find((s) => groups.has(s))
  const blocks = [...groups].flatMap(([section, own]) => {
    const rows = own.map((r) => ({ ...r, values: [...r.byDept, r.total] }))
    const lines = block(section, {
      rows,
      total: addUp(
        rows.map((r) => r.values),
        width,
      ),
    })
    return section === firstPl ? turned(lines) : lines
  })
  return [
    ...blocks,
    {
      kind: 'result',
      label: '借方 合計',
      values: [...tb.totalsByDept.map((t) => t.totalDebit), tb.totalDebit],
    },
    {
      kind: 'total',
      label: '貸方 合計',
      values: [...tb.totalsByDept.map((t) => t.totalCredit), tb.totalCredit],
    },
  ]
}

/** 記帳が済んでいない先の月は空欄にする（貸借の残高が、最後の月のまま横に並ばないように）。 */
const upToLast = (trend: MonthlyTrend, monthly: readonly number[]): Values =>
  monthly.map((v, i) => (trend.lastMonth !== null && trend.months[i] > trend.lastMonth ? null : v))

/** 損益の推移。列: 各月・合計。 */
export function trendPlLines(trend: MonthlyTrend): StatementLine[] {
  const groups = bySection(
    trend.rows
      .filter((r) => r.reportType === 'PL')
      .map((r) => ({ ...r, values: [...upToLast(trend, r.monthly), r.total] })),
  )
  const width = trend.months.length + 1
  const section = (name: string): Section => {
    const rows = groups.get(name) ?? []
    return {
      rows,
      total: upToLastTotal(
        trend,
        addUp(
          rows.map((r) => r.values),
          width,
        ),
      ),
    }
  }
  const [sales, costOfSales, expenses, otherIncome] = ['売上', '売上原価', '経費', 'その他'].map(
    section,
  )
  const combine = (...parts: [Section, 1 | -1][]): Values =>
    upToLastTotal(
      trend,
      Array.from({ length: width }, (_, i) =>
        parts.reduce((s, [p, sign]) => s + sign * (p.total[i] ?? 0), 0),
      ),
    )
  return incomeStatement({
    sales,
    costOfSales,
    expenses,
    otherIncome,
    grossProfit: combine([sales, 1], [costOfSales, -1]),
    netIncome: combine([sales, 1], [costOfSales, -1], [expenses, -1], [otherIncome, 1]),
    incomeLabel: SHORT_INCOME_LABEL,
  })
}
const upToLastTotal = (trend: MonthlyTrend, values: readonly number[]): Values => [
  ...upToLast(trend, values.slice(0, -1)),
  values.at(-1) ?? 0,
]

/** 貸借の推移（月末の残高）。列: 期首・各月末。 */
export function trendBsLines(trend: MonthlyTrend): StatementLine[] {
  const rows = trend.rows.map((r) => ({ ...r, values: [r.opening, ...upToLast(trend, r.monthly)] }))
  const groups = bySection(rows)
  const width = trend.months.length + 1
  const blank = (values: readonly number[]): Values => [
    values[0],
    ...upToLast(trend, values.slice(1)),
  ]
  const sum = (sections: readonly string[]): number[] =>
    addUp(
      sections.flatMap((s) => groups.get(s) ?? []).map((r) => r.values),
      width,
    )
  const blocks = (sections: readonly string[]): StatementLine[] =>
    sections.flatMap((s) => {
      const own = groups.get(s)
      return own ? block(s, { rows: own, total: blank(sum([s])) }) : []
    })
  // 当年の所得は、年初からその月までの損益の累計。
  let running = 0
  const pl = [sum(['売上', 'その他']), sum(['売上原価', '経費'])]
  const income = pl[0].map((v, i) => (i === 0 ? 0 : (running += v - pl[1][i])))
  const capital = sum(LIABILITY_SIDE)
  return [
    ...blocks(ASSET_SIDE),
    { kind: 'result', label: '資産 合計', values: blank(sum(ASSET_SIDE)) },
    ...turned(blocks(LIABILITY_SIDE)),
    { kind: 'subtotal', label: SHORT_INCOME_LABEL, values: blank(income) },
    {
      kind: 'total',
      label: '負債・資本 合計',
      values: blank(capital.map((v, i) => v + income[i])),
    },
  ]
}

/** 推移表の行を、前の月からの増減に直す。列は各月だけ。損益の最初の月は、比べる月が無いので空欄。 */
export function changeLines(lines: readonly StatementLine[], view: 'pl' | 'bs'): StatementLine[] {
  return lines.map((line) => {
    if (!line.values) return line
    const from = view === 'pl' ? [null, ...line.values.slice(0, -2)] : line.values.slice(0, -1)
    const to = view === 'pl' ? line.values.slice(0, -1) : line.values.slice(1)
    const change = to.map((v, i) => {
      const before = from[i]
      return v === null || before === null || (v === before && line.kind === 'account')
        ? null
        : v - before
    })
    return { ...line, values: change }
  })
}

/** 推移表（損益）の行から、売上・経費（売上原価を含む）・所得のグラフを作る。 */
export function overviewSeries(lines: readonly StatementLine[]): ChartSeries[] {
  const monthly = (label: string) =>
    lines.find((l) => l.kind !== 'section' && l.label === label)?.values?.slice(0, 12)
  const cost = monthly('差引原価')
  const expenses = monthly('経費 計')!.map((v, i) => (v === null ? null : v + (cost?.[i] ?? 0)))
  return [
    { label: '売上', color: 'var(--viz-1)', values: monthly('売上 計')! },
    { label: cost ? '売上原価と経費' : '経費', color: 'var(--viz-2)', values: expenses },
    { label: '所得', color: 'var(--viz-3)', values: monthly(SHORT_INCOME_LABEL)!, kind: 'line' },
  ]
}

/** 紙の途中で分けない、区分の行の数。これより長い区分は、分かれてもよい。 */
const KEPT_ROWS = 12

export interface SheetPart {
  from: number
  to: number
  /** turn=次のページから始める / keep=途中で分けない */
  page?: 'turn' | 'keep'
}

/** 表の行を、紙でページを分けるときの単位（区分ごと）に分ける。rowsPerSheet は、紙1枚に入る行の数。 */
export function sheetParts(lines: readonly StatementLine[], rowsPerSheet: number): SheetPart[] {
  // 左右の高さをそろえる表は、余白の行だけを伸ばすので分けない。
  if (lines.some((l) => l.kind === 'filler')) return [{ from: 0, to: lines.length }]
  const starts = lines.flatMap((l, i) => (i === 0 || l.kind === 'section' || l.turn ? [i] : []))
  return starts.map((from, n) => {
    const to = starts[n + 1] ?? lines.length
    if (lines[from].turn && lines.length > rowsPerSheet) return { from, to, page: 'turn' }
    return { from, to, page: to - from <= KEPT_ROWS ? 'keep' : undefined }
  })
}
