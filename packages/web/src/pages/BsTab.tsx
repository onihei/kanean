import { api, qsOf } from '../api.js'
import { MonthPicker } from '../components/MonthPicker.js'
import { NoEntries } from '../components/NoEntries.js'
import {
  columnWidth,
  compareColumns,
  CompareNote,
  ReportPage,
  StatementTable,
  useCompare,
  type StatementColumn,
} from '../components/report.js'
import { yen } from '../lib/format.js'
import { useReportPeriod } from '../lib/period.js'
import { useQuery } from '../lib/query.js'
import { bsLines, compareBsLines, type StatementLine } from '../lib/statement.js'
import { useWorkspace } from '../lib/workspace.js'
import { Hold } from '../ui/Hold.js'
import { Callout, Loaded } from '../ui/layout.js'

/** 貸借対照表。月を選ぶと、その月末の残高になる。 */
export function BsTab() {
  const { year } = useWorkspace()
  const { period, setPeriod } = useReportPeriod()
  const [compare, compareCheck] = useCompare()
  const base = compare ? '/api/reports/comparison/bs' : '/api/reports/bs'
  const at = period.month
    ? `${year.year}年${Number(period.month.slice(5))}月末`
    : `${year.year}年12月31日`
  return (
    <ReportPage
      title="貸借対照表"
      period={at}
      csv={{
        path: `${base}.csv${qsOf({ to: useClosingDate() })}`,
        filename: `貸借対照表${compare ? '_前年比較' : ''}_${at}.csv`,
      }}
      views={compareCheck}
      controls={{
        below: (
          <MonthPicker
            value={period.month}
            allLabel="期末"
            onChange={(month) => setPeriod({ ...period, month })}
          />
        ),
      }}
    >
      <Hold id={String(compare)}>{compare ? <Compare /> : <Standard />}</Hold>
    </ReportPage>
  )
}

/** 残高を見る日。期末なら undefined。 */
const useClosingDate = (): string | undefined => useReportPeriod().range.to

interface Parts {
  columns: readonly StatementColumn[]
  assets: StatementLine[]
  liabilities: StatementLine[]
}
/** 左右に並べる。短い側は締めの行の前をあけて、合計を同じ高さにそろえる。 */
function SideBySide({ columns, assets, liabilities }: Parts) {
  const closed = (lines: StatementLine[]) => lines.toSpliced(-1, 0, { kind: 'filler', label: '' })
  const same = columns.map((c, i) => ({
    ...c,
    width: columnWidth(
      c,
      [...assets, ...liabilities].map((l) => l.values?.[i]),
    ),
  }))
  return (
    <div className="bs-sides">
      <StatementTable heading="資産の部" columns={same} lines={closed(assets)} />
      <StatementTable heading="負債・資本の部" columns={same} lines={closed(liabilities)} />
    </div>
  )
}
/** 列が多いときは上下に並べる。 */
const Stacked = ({ columns, assets, liabilities }: Parts) => (
  <div className="stack">
    <StatementTable heading="資産の部" columns={columns} lines={assets} />
    <StatementTable heading="負債・資本の部" columns={columns} lines={liabilities} />
  </div>
)

const Nothing = () => (
  <NoEntries icon="bs">資産・負債と元入金の残高を、期首と並べて出します。</NoEntries>
)
const isEmpty = ({
  assets,
  liabilities,
  equity,
}: Record<'assets' | 'liabilities' | 'equity', readonly { rows: readonly unknown[] }[]>): boolean =>
  [...assets, ...liabilities, ...equity].every((s) => s.rows.length === 0)

function Standard() {
  const { period } = useReportPeriod()
  const to = useClosingDate()
  const query = useQuery('bs', { to }, () => api.bs(to))
  const columns: StatementColumn[] = [
    { label: '期首', kind: 'money', width: 90 },
    {
      label: period.month ? `${Number(period.month.slice(5))}月末` : '期末',
      kind: 'balance',
      width: 90,
    },
    { label: '構成比', kind: 'ratio', width: 74 },
  ]
  return (
    <Loaded query={query}>
      {(bs) =>
        bs &&
        (isEmpty(bs) ? (
          <Nothing />
        ) : (
          <>
            {!bs.balanced && (
              <Callout kind="error">
                資産と負債・資本の合計が{' '}
                {yen(Math.abs(bs.totalAssets - bs.totalLiabilities - bs.totalEquity))}{' '}
                合っていません。開始残高を確かめてください。
              </Callout>
            )}
            <SideBySide columns={columns} {...bsLines(bs)} />
          </>
        ))
      }
    </Loaded>
  )
}

function Compare() {
  const { year } = useWorkspace()
  const { period } = useReportPeriod()
  const to = useClosingDate()
  const query = useQuery('bsCompare', { to }, () => api.compareBs(to))
  return (
    <Loaded query={query}>
      {(bs) =>
        bs &&
        (isEmpty(bs) ? (
          <Nothing />
        ) : (
          <>
            <CompareNote hasPrior={bs.hasPrior} period={period} />
            <Stacked
              columns={compareColumns(`${year.year}年`, `${year.year - 1}年`, 132)}
              {...compareBsLines(bs)}
            />
          </>
        ))
      }
    </Loaded>
  )
}
