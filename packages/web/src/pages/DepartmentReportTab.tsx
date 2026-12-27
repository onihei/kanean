import { api, qsOf, type DepartmentColumn } from '../api.js'
import { ReportPage, StatementTable, usePeriodControls } from '../components/report.js'
import { useReportPeriod } from '../lib/period.js'
import { useKept, useQuery } from '../lib/query.js'
import { departmentPlLines, departmentTrialLines, type StatementLine } from '../lib/statement.js'
import { formatHash } from '../nav/route.js'
import { Empty, Loaded, Seg } from '../ui/layout.js'

type View = 'pl' | 'trial'

/** 部門別の損益計算書・試算表。 */
export function DepartmentReportTab() {
  const { period, setPeriod, range, label } = useReportPeriod()
  const [view, setView] = useKept<View>('dept/view', 'pl')
  const title = view === 'pl' ? '部門別損益計算書' : '部門別試算表'
  return (
    <ReportPage
      title={title}
      period={label}
      csv={{
        path: `/api/reports/${view === 'pl' ? 'department-pl' : 'department-trial-balance'}.csv${qsOf({ ...range })}`,
        filename: `${title}_${label}.csv`,
      }}
      views={
        <Seg
          label="見方"
          value={view}
          onChange={setView}
          options={[
            { value: 'pl', label: '損益計算書' },
            { value: 'trial', label: '試算表' },
          ]}
        />
      }
      controls={usePeriodControls(period, setPeriod)}
    >
      {view === 'pl' ? <Pl /> : <Trial />}
    </ReportPage>
  )
}

/** これより部門が多ければ、文字と余白を詰め、科目と合計を残して横に送れる表にする。 */
const WIDE = 4

function Report({
  departments,
  lines,
}: {
  departments: readonly DepartmentColumn[]
  lines: readonly StatementLine[]
}) {
  const dense = departments.length > WIDE
  const width = dense ? 88 : 124
  return (
    <StatementTable
      dense={dense}
      labelWidth={dense ? 128 : undefined}
      columns={[
        ...departments.map((d) => ({ label: d.departmentName, kind: 'money' as const, width })),
        { label: '合計', kind: 'money', width, stay: dense },
      ]}
      lines={lines}
    />
  )
}

function Pl() {
  const { range } = useReportPeriod()
  const query = useQuery('departmentPl', range, () => api.departmentPl(range))
  return (
    <Loaded query={query}>
      {(pl) =>
        pl &&
        (hasDepartments(pl.departments) ? (
          <Report departments={pl.departments} lines={departmentPlLines(pl)} />
        ) : (
          <NoDepartments />
        ))
      }
    </Loaded>
  )
}

function Trial() {
  const { range } = useReportPeriod()
  const query = useQuery('departmentTrial', range, () => api.departmentTrialBalance(range))
  return (
    <Loaded query={query}>
      {(tb) =>
        tb &&
        (hasDepartments(tb.departments) ? (
          <>
            <p className="note">
              部門ごとの期間中の動きです。繰り越した残高は部門に分かれていないので含みません。
            </p>
            <Report departments={tb.departments} lines={departmentTrialLines(tb)} />
          </>
        ) : (
          <NoDepartments />
        ))
      }
    </Loaded>
  )
}

const hasDepartments = (departments: readonly DepartmentColumn[]): boolean =>
  departments.some((d) => d.departmentId !== null)

function NoDepartments() {
  return (
    <Empty icon="dept" title="この期間に、部門の付いた仕訳はありません">
      <p>
        店舗や事業ごとに損益を分けたいときに使います。設定で部門を追加し、仕訳の「取引先・部門・行の摘要」で選んでください。
      </p>
      <a className="btn" href={formatHash({ tab: 'settings', settingsSection: 'departments' })}>
        部門を追加する
      </a>
    </Empty>
  )
}
