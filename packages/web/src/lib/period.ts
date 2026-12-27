import { monthBounds } from './format.js'
import { useKept } from './query.js'
import { useWorkspace } from './workspace.js'

/** 帳票で集計する期間。月を選ぶと、その月だけか、年初からその月までの累計にできる。 */
export interface ReportPeriod {
  /** 'YYYY-MM'。null は通年。 */
  month: string | null
  /** 年初から month まで。 */
  upTo: boolean
}
/** API に渡す範囲。通年ならどちらも無い。 */
export interface PeriodRange {
  from?: string
  to?: string
}

export function rangeOf({ month, upTo }: ReportPeriod): PeriodRange {
  if (!month) return {}
  const { from, to } = monthBounds(month)
  return { from: upTo ? `${month.slice(0, 4)}-01-01` : from, to }
}

const monthNo = (month: string): number => Number(month.slice(5))

/** 期間の名前（「2026年」「2026年11月」「2026年1月〜11月」）。 */
export function periodLabel({ month, upTo }: ReportPeriod, year: number): string {
  if (!month) return `${year}年`
  return upTo && monthNo(month) > 1
    ? `${year}年1月〜${monthNo(month)}月`
    : `${year}年${monthNo(month)}月`
}

/** 帳票の期間。どの帳票でも同じ期間を見続けられるように、画面をまたいで1つを共有する。 */
export function useReportPeriod(): {
  period: ReportPeriod
  setPeriod: (next: ReportPeriod) => void
  range: PeriodRange
  label: string
} {
  const { year } = useWorkspace()
  const [period, setPeriod] = useKept<ReportPeriod>('report/period', { month: null, upTo: false })
  return { period, setPeriod, range: rangeOf(period), label: periodLabel(period, year.year) }
}
