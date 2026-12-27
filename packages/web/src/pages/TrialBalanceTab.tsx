import { api, qsOf } from '../api.js'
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
import { compareTrialLines, trialLines } from '../lib/statement.js'
import { useWorkspace } from '../lib/workspace.js'
import { yen } from '../lib/format.js'
import { Hold } from '../ui/Hold.js'
import { Callout, Loaded } from '../ui/layout.js'
import { formatHash } from '../nav/route.js'

/** 残高試算表。 */
export function TrialBalanceTab() {
  const { period, setPeriod, range, label } = useReportPeriod()
  const [compare, compareCheck] = useCompare()
  const [subs, setSubs] = useKept('trial/subs', false)
  const base = compare ? '/api/reports/comparison/trial-balance' : '/api/reports/trial-balance'
  return (
    <ReportPage
      title="試算表"
      period={label}
      csv={{
        path: `${base}.csv${qsOf({ ...range, subs })}`,
        filename: `試算表${compare ? '_前年比較' : ''}${subs ? '_補助科目つき' : ''}_${label}.csv`,
      }}
      views={
        <>
          {compareCheck}
          <label className="check">
            <input type="checkbox" checked={subs} onChange={(e) => setSubs(e.target.checked)} />
            補助科目も出す
          </label>
        </>
      }
      controls={usePeriodControls(period, setPeriod)}
    >
      <Hold id={String(compare)}>
        {compare ? <Compare subs={subs} /> : <Standard subs={subs} />}
      </Hold>
    </ReportPage>
  )
}

function Standard({ subs }: { subs: boolean }) {
  const { period, range } = useReportPeriod()
  const query = useQuery('trial', range, () => api.trialBalance(range))
  const columns: StatementColumn[] = [
    {
      label:
        period.month && !period.upTo && !period.month.endsWith('-01') ? '前月繰越' : '前期繰越',
      kind: 'money',
      width: 128,
    },
    { label: '借方', kind: 'money', width: 128 },
    { label: '貸方', kind: 'money', width: 128 },
    { label: '残高', kind: 'balance', width: 128 },
    { label: '構成比', kind: 'ratio', width: 84 },
  ]
  return (
    <Loaded query={query}>
      {(tb) =>
        !tb || tb.rows.length === 0 ? (
          <NoEntries icon="trial">
            科目ごとの繰越・動き・残高を並べて、借方と貸方が合っているかを確かめます。
          </NoEntries>
        ) : (
          <>
            {tb.openingDifference !== 0 && (
              <Callout
                kind="warn"
                actions={
                  <a
                    className="btn btn-sm"
                    href={formatHash({ tab: 'settings', settingsSection: 'opening' })}
                  >
                    開始残高を直す
                  </a>
                }
              >
                開始残高の借方と貸方が {yen(Math.abs(tb.openingDifference))}{' '}
                合っていません。貸借対照表も同じだけずれます。
              </Callout>
            )}
            <StatementTable columns={columns} lines={trialLines(tb, subs)} />
          </>
        )
      }
    </Loaded>
  )
}

function Compare({ subs }: { subs: boolean }) {
  const { year } = useWorkspace()
  const { period, range } = useReportPeriod()
  const query = useQuery('trialCompare', range, () => api.compareTrialBalance(range))
  return (
    <Loaded query={query}>
      {(tb) =>
        tb && (
          <>
            <CompareNote hasPrior={tb.hasPrior} period={period} />
            <StatementTable
              columns={compareColumns(`${year.year}年`, `${year.year - 1}年`, 132)}
              lines={compareTrialLines(tb, subs)}
            />
          </>
        )
      }
    </Loaded>
  )
}
