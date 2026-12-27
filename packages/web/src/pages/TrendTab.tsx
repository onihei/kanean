import { useState } from 'react'
import { api, type MonthlyTrend } from '../api.js'
import { NoEntries } from '../components/NoEntries.js'
import {
  HouseholdNote,
  ReportPage,
  StatementTable,
  type StatementColumn,
} from '../components/report.js'
import { useReportPeriod } from '../lib/period.js'
import { useKept, useQuery } from '../lib/query.js'
import {
  changeLines,
  overviewSeries,
  trendBsLines,
  trendPlLines,
  type StatementLine,
} from '../lib/statement.js'
import { useWorkspace } from '../lib/workspace.js'
import { formatHash, useHashRoute } from '../nav/route.js'
import { MonthlyChart, type ChartSeries } from '../ui/Chart.js'
import { yenCell } from '../ui/cols.js'
import { Loaded, Panel, Seg } from '../ui/layout.js'

type View = 'pl' | 'bs'
type Figures = 'amount' | 'change'

/** 月次推移表。上のグラフは、ふだんは売上・経費・所得、行を選ぶとその行の動きになる。 */
export function TrendTab() {
  const { year } = useWorkspace()
  const [view, setView] = useKept<View>('trend/view', 'pl')
  const [figures, setFigures] = useKept<Figures>('trend/figures', 'amount')
  const query = useQuery('trend', null, () => api.monthlyTrend())
  return (
    <ReportPage
      title="推移表"
      period={figures === 'amount' ? `${year.year}年` : `${year.year}年　前の月との差`}
      csv={{ path: '/api/reports/monthly-trend.csv', filename: `推移表_${year.year}年.csv` }}
      views={
        <Seg
          label="見方"
          value={view}
          onChange={setView}
          options={[
            { value: 'pl', label: '損益（月ごとの額）' },
            { value: 'bs', label: '貸借（月末の残高）' },
          ]}
        />
      }
      controls={{
        side: (
          <Seg
            label="表の数字"
            value={figures}
            onChange={setFigures}
            options={[
              { value: 'amount', label: view === 'pl' ? '額' : '残高' },
              { value: 'change', label: '前の月との差' },
            ]}
          />
        ),
      }}
    >
      <Loaded query={query}>
        {(trend) =>
          !trend || trend.rows.length === 0 ? (
            <NoEntries icon="trend">売上・経費・残高の月ごとの動きを並べます。</NoEntries>
          ) : (
            <Trend key={view} trend={trend} view={view} figures={figures} />
          )
        }
      </Loaded>
    </ReportPage>
  )
}

const LABEL_WIDTH = 106
const CHART_HEIGHT = 200
/** 凡例の高さ。1行だけのグラフには凡例が無いので、その分を図に足して、下の表が動かないようにする。 */
const LEGEND_HEIGHT = 23

function Trend({ trend, view, figures }: { trend: MonthlyTrend; view: View; figures: Figures }) {
  const { tab } = useHashRoute()
  const { setPeriod } = useReportPeriod()
  const [selected, setSelected] = useState<number | null>(null)
  const months = trend.months.map((m) => `${Number(m.slice(5))}月`)
  const isPl = view === 'pl'
  const lines = isPl ? trendPlLines(trend) : trendBsLines(trend)
  const shown = figures === 'amount' ? lines : changeLines(lines, view)
  /** 行の値から、12か月ぶんだけを取り出す。 */
  const monthly = (line: StatementLine) =>
    isPl ? line.values!.slice(0, 12) : line.values!.slice(1)
  /** 月の列は、どれも同じ幅にする。増減の「+」は △ と同じ幅で見積もる。 */
  const inMonths = shown.flatMap((l) =>
    !l.values ? [] : figures === 'amount' ? monthly(l) : l.values.map((v) => v && -Math.abs(v)),
  )
  const width = `max(54px, ${yenCell(inMonths)})`
  const columns: StatementColumn[] = [
    ...(isPl || figures === 'change' ? [] : [{ label: '期首', kind: 'money' as const, width }]),
    ...months.map((label) => ({
      label,
      kind: figures === 'amount' ? ('money' as const) : ('delta' as const),
      width,
    })),
    ...(isPl && figures === 'amount'
      ? [{ label: '合計', kind: 'money' as const, width: 58, stay: true }]
      : []),
  ]
  /** 押した列の月の元帳を開く。期首と合計は、年の全体。 */
  const drill = (column: number) =>
    setPeriod({
      month: trend.months[columns[0].label === '期首' ? column - 1 : column] ?? null,
      upTo: false,
    })
  const line = selected === null ? null : lines[selected]
  const series: ChartSeries[] = line
    ? [{ label: line.label, color: 'var(--viz-1)', values: monthly(line) }]
    : isPl
      ? overviewSeries(lines)
      : [
          {
            label: '資産 合計',
            color: 'var(--viz-1)',
            values: monthly(lines.find((l) => l.label === '資産 合計')!),
          },
        ]
  const title = line ? line.label : isPl ? '売上・経費・所得' : '資産 合計'
  return (
    <div className="stack">
      <div className="screen-only">
        <Panel
          title={title}
          note={
            line
              ? undefined
              : '表の科目を選ぶとその科目のグラフに、数字を押すとその月の元帳になります'
          }
          actions={
            line && (
              <>
                {line.accountId != null && (
                  <a
                    className="btn btn-sm"
                    href={formatHash({ tab, ledgerAccountId: line.accountId })}
                    onClick={() => setPeriod({ month: null, upTo: false })}
                  >
                    元帳を見る
                  </a>
                )}
                <button type="button" className="btn btn-sm" onClick={() => setSelected(null)}>
                  元に戻す
                </button>
              </>
            )
          }
        >
          <MonthlyChart
            title={`${title}の月ごとの推移`}
            labels={months}
            series={series}
            height={CHART_HEIGHT + (isPl && line ? LEGEND_HEIGHT : 0)}
          />
          {isPl && <HouseholdNote trend={trend} />}
        </Panel>
      </div>
      <StatementTable
        dense
        labelWidth={LABEL_WIDTH}
        columns={columns}
        lines={shown}
        selected={selected}
        onSelect={(i) => setSelected(i === selected ? null : i)}
        onDrill={drill}
      />
      <div className="print-only">{isPl && <HouseholdNote trend={trend} />}</div>
    </div>
  )
}
