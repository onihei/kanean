import { api, qsOf, type ProfitAndLoss } from '../api.js'
import { NoEntries } from '../components/NoEntries.js'
import {
  compareColumns,
  CompareNote,
  ReportPage,
  StatementTable,
  useCompare,
  usePeriodControls,
  type StatementColumn,
} from '../components/report.js'
import { useReportPeriod } from '../lib/period.js'
import { useKept, useQuery } from '../lib/query.js'
import { comparePlLines, plLines, taxExcludedPlLines } from '../lib/statement.js'
import { useWorkspace } from '../lib/workspace.js'
import { formatHash, useHashRoute } from '../nav/route.js'
import { Hold } from '../ui/Hold.js'
import { Empty, Loaded, Panel, Seg } from '../ui/layout.js'
import { Money } from '../ui/Money.js'

type Tax = 'included' | 'excluded'

/** 損益計算書。 */
export function PlTab() {
  const { period, setPeriod, range, label } = useReportPeriod()
  const [tax, setTax] = useKept<Tax>('pl/tax', 'included')
  const [compare, compareCheck] = useCompare()
  const excluded = tax === 'excluded'
  const path = compare ? 'comparison/pl' : excluded ? 'tax-excluded-pl' : 'pl'
  return (
    <ReportPage
      title="損益計算書"
      period={`${label}${excluded ? '　税抜' : ''}`}
      csv={{
        path: `/api/reports/${path}.csv${qsOf({ ...range, tax: compare && excluded ? 'excluded' : undefined })}`,
        filename:
          ['損益計算書', excluded && '税抜', compare && '前年比較', label]
            .filter(Boolean)
            .join('_') + '.csv',
      }}
      views={
        <>
          <Seg
            label="消費税"
            value={tax}
            onChange={setTax}
            options={[
              { value: 'included', label: '税込' },
              { value: 'excluded', label: '税抜' },
            ]}
          />
          {compareCheck}
        </>
      }
      controls={usePeriodControls(period, setPeriod)}
    >
      {excluded && (
        <p className="note">
          仕訳の税区分から消費税を抜いた額です。申告書は税込で記帳した額から作ります。
        </p>
      )}
      <Hold id={`${compare} ${tax}`}>
        {compare ? <Compare tax={tax} /> : excluded ? <TaxExcluded /> : <Standard />}
      </Hold>
    </ReportPage>
  )
}

/** この期間に動いた科目が無いとき。帳簿に仕訳が無いのか、選んだ月に無いだけなのかを分ける。 */
function Nothing() {
  const { period } = useReportPeriod()
  if (period.month) return <Empty icon="pl" title="この期間の売上と経費はありません" />
  return <NoEntries icon="pl">売上と経費を、科目ごとに集計して出します。</NoEntries>
}
const isEmpty = ({
  sales,
  costOfSales,
  expenses,
  otherIncome,
}: Record<
  'sales' | 'costOfSales' | 'expenses' | 'otherIncome',
  { rows: readonly unknown[] }
>): boolean => [sales, costOfSales, expenses, otherIncome].every((s) => s.rows.length === 0)

const STANDARD: StatementColumn[] = [
  { label: '金額', kind: 'money', width: 116 },
  { label: '売上比', kind: 'ratio', width: 78 },
]
function Standard() {
  const { range } = useReportPeriod()
  const query = useQuery('pl', range, () => api.pl(range))
  return (
    <Loaded query={query}>
      {(pl) =>
        pl &&
        (isEmpty(pl) ? (
          <Nothing />
        ) : (
          <div className="report-with-side even">
            <StatementTable columns={STANDARD} lines={plLines(pl)} />
            <ExpenseRanking pl={pl} />
          </div>
        ))
      }
    </Loaded>
  )
}

const RANKED = 10

/** 経費の多い順。表は科目の順に並ぶので、どこに使ったかはこちらで見る。 */
function ExpenseRanking({ pl }: { pl: ProfitAndLoss }) {
  const { tab } = useHashRoute()
  const total = pl.costOfSales.total + pl.expenses.total
  const ranked = [...pl.costOfSales.rows, ...pl.expenses.rows]
    .filter((r) => r.amount > 0)
    .sort((a, b) => b.amount - a.amount)
  if (ranked.length < 2) return null
  const rest = ranked.slice(RANKED).reduce((s, r) => s + r.amount, 0)
  const bars = [
    ...ranked
      .slice(0, RANKED)
      .map((r) => ({ id: r.accountId, label: r.accountName, amount: r.amount })),
    ...(rest > 0 ? [{ id: null, label: 'ほかの科目', amount: rest }] : []),
  ]
  const max = Math.max(...bars.map((b) => b.amount))
  return (
    <Panel
      title="経費の多い順"
      note={pl.costOfSales.total > 0 ? '売上原価を含む' : undefined}
      actions={
        <span className="muted small">
          {pl.costOfSales.total > 0 ? '原価と経費' : '経費'}のうち
        </span>
      }
    >
      <ol className="ranking">
        {bars.map((b) => (
          <li key={b.label}>
            <span className="row">
              <span className="grow">
                {b.id === null ? (
                  b.label
                ) : (
                  <a className="plain" href={formatHash({ tab, ledgerAccountId: b.id })}>
                    {b.label}
                  </a>
                )}
              </span>
              <Money v={b.amount} />
              <span className="num sub small share">{Math.round((b.amount / total) * 100)}%</span>
            </span>
            <span className="bar">
              <i style={{ width: `${(b.amount / max) * 100}%` }} />
            </span>
          </li>
        ))}
      </ol>
    </Panel>
  )
}

const TAX_EXCLUDED: StatementColumn[] = [
  { label: '税込', kind: 'money', width: 130 },
  { label: 'うち消費税', kind: 'money', width: 120 },
  { label: '税抜', kind: 'money', width: 130 },
]
function TaxExcluded() {
  const { range } = useReportPeriod()
  const query = useQuery('plTaxExcluded', range, () => api.taxExcludedPl(range))
  return (
    <Loaded query={query}>
      {(pl) =>
        pl &&
        (isEmpty(pl) ? (
          <Nothing />
        ) : (
          <StatementTable columns={TAX_EXCLUDED} lines={taxExcludedPlLines(pl)} />
        ))
      }
    </Loaded>
  )
}

function Compare({ tax }: { tax: Tax }) {
  const { year } = useWorkspace()
  const { period, range } = useReportPeriod()
  const query = useQuery('plCompare', { ...range, tax }, () =>
    api.comparePl({ ...range, tax: tax === 'excluded' ? tax : undefined }),
  )
  return (
    <Loaded query={query}>
      {(pl) =>
        pl &&
        (isEmpty(pl) ? (
          <Nothing />
        ) : (
          <>
            <CompareNote hasPrior={pl.hasPrior} period={period} />
            <StatementTable
              columns={compareColumns(`${year.year}年`, `${year.year - 1}年`)}
              lines={comparePlLines(pl)}
            />
          </>
        ))
      }
    </Loaded>
  )
}
