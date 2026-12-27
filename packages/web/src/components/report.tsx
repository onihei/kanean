import { useState, type ReactNode } from 'react'
import { api, type MonthlyTrend } from '../api.js'
import { todayIso } from '../lib/date.js'
import { yen, yenText } from '../lib/format.js'
import type { ReportPeriod } from '../lib/period.js'
import { useKept, useQuery } from '../lib/query.js'
import { sheetParts, type StatementLine } from '../lib/statement.js'
import { useWorkspace } from '../lib/workspace.js'
import { formatHash, useHashRoute } from '../nav/route.js'
import { Page, Seg } from '../ui/layout.js'
import { yenCell } from '../ui/cols.js'
import { Money } from '../ui/Money.js'
import { PrintButton } from '../ui/print.js'
import { CsvButton } from './CsvButton.js'
import { MonthPicker } from './MonthPicker.js'

/** 帳票の画面に共通の枠と表。 */

/** 見ている年度の、確認待ちの仕訳の件数。 */
function useDrafts(): number {
  const { year } = useWorkspace()
  return (
    useQuery('draftCount', null, api.draftCount, true).data?.years.find((y) => y.year === year.year)
      ?.count ?? 0
  )
}

/** 紙に書く断り。渡された人が、すべて入った数字だと思わないようにする。 */
export function useDraftNote(): string | null {
  const drafts = useDrafts()
  return drafts > 0 ? `確認待ちの${drafts}件は入っていません` : null
}

export function ReportPage({
  title,
  period,
  csv,
  views,
  controls,
  children,
}: {
  title: string
  /** 集計している期間の名前（印刷したときに題の横に出す）。 */
  period: string
  csv: { path: string; filename: string }
  /** 見方の切り替え。 */
  views?: ReactNode
  /** views の右に並べるもの・その下の月の並び。 */
  controls?: { side?: ReactNode; below?: ReactNode }
  children: ReactNode
}) {
  const drafts = useDrafts()
  return (
    <Page
      title={title}
      lead={
        drafts > 0 && (
          <>
            確定した仕訳の集計です。
            <a href={formatHash({ tab: 'services' })}>確認待ちの{drafts}件</a>は入っていません。
          </>
        )
      }
      actions={
        <>
          <CsvButton {...csv} />
          <PrintButton />
        </>
      }
      caption={`${period}　（単位: 円）`}
      captionNote={useDraftNote()}
    >
      {(views || controls?.side) && (
        <div className="toolbar">
          {views}
          <span className="spacer" />
          {controls?.side}
        </div>
      )}
      {controls?.below}
      {children}
    </Page>
  )
}

/** 期間の選択。月の並びと、月だけ・年初からの累計の切り替え。 */
export function usePeriodControls(
  period: ReportPeriod,
  setPeriod: (next: ReportPeriod) => void,
): { side: ReactNode; below: ReactNode } {
  const month = period.month ? Number(period.month.slice(5)) : 0
  return {
    side: month > 1 && (
      <Seg
        label="集計する範囲"
        value={period.upTo ? 'upTo' : 'month'}
        options={[
          { value: 'month', label: `${month}月だけ` },
          { value: 'upTo', label: `1月〜${month}月` },
        ]}
        onChange={(v) => setPeriod({ ...period, upTo: v === 'upTo' })}
      />
    ),
    below: (
      <MonthPicker value={period.month} onChange={(m) => setPeriod({ ...period, month: m })} />
    ),
  }
}

/** 前の年度と並べるか。どの帳票でも同じ設定にして、帳票を移っても続けて比べられるようにする。 */
export function useCompare(): [boolean, ReactNode] {
  const [compare, setCompare] = useKept('report/compare', false)
  return [
    compare,
    <label key="compare" className="check">
      <input type="checkbox" checked={compare} onChange={(e) => setCompare(e.target.checked)} />
      前年と比べる
    </label>,
  ]
}

/** 列。money=金額（0は空欄） / balance=残高（0も書く） / delta=増減 / ratio=百分率 / change=増減率 */
export interface StatementColumn {
  label: ReactNode
  kind: 'money' | 'balance' | 'delta' | 'ratio' | 'change'
  /** 列の幅。数なら（金額の列では）それより桁の多い額があれば広がり、文字なら CSS の長さのまま使う。 */
  width?: number | string
  /** 横に送っても、右端に残す列。 */
  stay?: boolean
}

/** 比べる列（当年・前年・増減・増減率）。 */
export const compareColumns = (current: string, prior: string, width = 118): StatementColumn[] => [
  { label: current, kind: 'balance', width },
  { label: prior, kind: 'balance', width },
  { label: '増減', kind: 'delta', width },
  { label: '増減率', kind: 'change', width: 96 },
]

export function StatementTable({
  columns,
  lines,
  heading = '科目',
  labelWidth,
  dense = false,
  selected,
  onSelect,
  onDrill,
}: {
  columns: readonly StatementColumn[]
  lines: readonly StatementLine[]
  heading?: string
  /** 科目の列の幅。省くと、ほかの列の残りをすべて使う。 */
  labelWidth?: number
  /** 列が多い表。文字と余白を詰める。 */
  dense?: boolean
  /** 行を選べる表で、選んでいる行の番号。 */
  selected?: number | null
  onSelect?: (index: number) => void
  /** 科目の数字を押すと元帳を開く表で、押した列の期間を元帳に伝える。 */
  onDrill?: (column: number) => void
}) {
  const { tab } = useHashRoute()
  const shape = dense ? 'dense' : columns.length <= FEW ? 'few' : ''
  return (
    <div className={dense ? 'tbl-wrap' : 'tbl-wrap sticky-head'}>
      <table className={`tbl fixed statement ${shape}`}>
        <colgroup>
          <col style={{ width: labelWidth }} />
          {columns.map((c, i) => (
            <col
              key={i}
              style={{
                width: columnWidth(
                  c,
                  lines.map((l) => l.values?.[i]),
                ),
              }}
            />
          ))}
        </colgroup>
        <thead>
          <tr>
            <th className={dense ? 'sticky' : undefined}>{heading}</th>
            {columns.map((c, i) => (
              <th key={i} className={c.stay ? 'num sticky end' : 'num'}>
                <span
                  className="col-name"
                  title={typeof c.label === 'string' && c.label.length > 7 ? c.label : undefined}
                >
                  {c.label}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        {sheetParts(lines, dense ? WIDE_SHEET_ROWS : SHEET_ROWS).map(({ from, to, page }) => (
          <tbody key={from} className={page}>
            {lines.slice(from, to).map((line, k) => {
              const i = from + k
              return line.kind === 'section' ? (
                <tr key={i} className="group">
                  <td className={dense ? 'sticky' : undefined}>{line.label}</td>
                  <td colSpan={columns.length} />
                </tr>
              ) : line.kind === 'filler' ? (
                <tr key={i} className="filler" aria-hidden>
                  <td colSpan={columns.length + 1} />
                </tr>
              ) : (
                <tr
                  key={i}
                  className={[line.kind, onSelect && 'clickable', selected === i && 'selected']
                    .filter(Boolean)
                    .join(' ')}
                  onClick={onSelect && (() => onSelect(i))}
                >
                  <td className={dense ? 'sticky' : undefined}>
                    {onSelect ? (
                      <button
                        type="button"
                        className="plain"
                        aria-pressed={selected === i}
                        title={`${line.label} をグラフにする`}
                      >
                        {line.label}
                      </button>
                    ) : line.accountId == null ? (
                      line.label
                    ) : (
                      <a
                        className="plain cover"
                        href={formatHash({
                          tab,
                          ledgerAccountId: line.accountId,
                          ledgerSubId: line.subAccountId,
                        })}
                        title={`${line.label} の元帳を開く`}
                      >
                        {line.label}
                      </a>
                    )}
                  </td>
                  {columns.map((c, j) => {
                    const cell = <Cell value={line.values?.[j] ?? null} kind={c.kind} line={line} />
                    return (
                      <td
                        key={j}
                        className={['num', !isYen(c.kind) && 'sub', c.stay && 'sticky end']
                          .filter(Boolean)
                          .join(' ')}
                      >
                        {onDrill && line.accountId != null && line.values?.[j] ? (
                          // 数字は多いので Tab では止めない。キーボードでは、行を選ぶと出る「元帳を見る」から開く。
                          <a
                            className="drill"
                            tabIndex={-1}
                            href={formatHash({
                              tab,
                              ledgerAccountId: line.accountId,
                              ledgerSubId: line.subAccountId,
                            })}
                            onClick={(e) => {
                              e.stopPropagation()
                              onDrill(j)
                            }}
                          >
                            {cell}
                          </a>
                        ) : (
                          cell
                        )}
                      </td>
                    )
                  })}
                </tr>
              )
            })}
          </tbody>
        ))}
      </table>
    </div>
  )
}

/** 数字の列がこれより多くなければ、紙では余白を広く取って、科目と金額を近づける。 */
const FEW = 2
/** 紙1枚に入る行の数。列の多い表（dense）は、横長の紙に詰めて刷る。 */
const SHEET_ROWS = 40
const WIDE_SHEET_ROWS = 30

const isYen = (kind: StatementColumn['kind']): boolean => kind !== 'ratio' && kind !== 'change'

/** 列の幅。金額の列は、桁の多い額があれば広げる。 */
export const columnWidth = (
  c: StatementColumn,
  values: readonly (number | null | undefined)[],
): StatementColumn['width'] =>
  typeof c.width === 'number' && isYen(c.kind) ? `max(${c.width}px, ${yenCell(values)})` : c.width

function Cell({
  value,
  kind,
  line,
}: {
  value: number | null
  kind: StatementColumn['kind']
  line: StatementLine
}) {
  if (value === null) return kind === 'change' ? <span className="muted">—</span> : null
  switch (kind) {
    case 'money':
    case 'balance': {
      const zero =
        kind === 'money' && line.kind !== 'result' && line.kind !== 'total' ? '' : undefined
      return line.contra ? <Money v={-value} less zero={zero} /> : <Money v={value} zero={zero} />
    }
    // 経費の減少のように、減ることが悪いとは限らない。増減は色で良し悪しを付けない。
    case 'delta':
      return <>{value > 0 ? `+${yenText(value)}` : yenText(value)}</>
    case 'ratio':
      return <>{percentText(value)}</>
    case 'change':
      return (
        <>
          {value > 0 ? '+' : ''}
          {percentText(value)}
        </>
      )
  }
}
const percentText = (n: number): string => `${n < 0 ? '△' : ''}${Math.abs(n).toFixed(1)}%`

/** 前の年度と比べる画面で、比べる年度が無いとき・年の途中のときの断り。 */
export function CompareNote({ hasPrior, period }: { hasPrior: boolean; period: ReportPeriod }) {
  const { year } = useWorkspace()
  const [today] = useState(todayIso)
  if (!hasPrior)
    return <p className="note">この帳簿には{year.year - 1}年度がないので、前の年の列は空です。</p>
  if (!period.month && today >= year.startDate && today <= year.endDate)
    return (
      <p className="note">
        {year.year}年は途中までの数字です。月を選ぶと、前の年の同じ時期と比べられます。
      </p>
    )
  return null
}

/** 月ごとの経費のグラフに添える断り。家事按分の仕訳は期末にまとめて入るので、その月の経費だけが小さく（負にも）なる。 */
export function HouseholdNote({ trend: { months, household } }: { trend: MonthlyTrend }) {
  const last = months.at(-1)
  if (household === 0 || !last) return null
  return (
    <p className="chart-note">
      {Number(last.slice(5))}月の経費は、1年分の家事按分 {yen(household)}をまとめて除いた額です
    </p>
  )
}
