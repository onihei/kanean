import type { ReactNode } from 'react'
import { useWorkspace } from '../lib/workspace.js'
import { useStartNextYear } from '../nav/startNextYear.js'

/** 仕訳を入れられない日付（締めた年度・まだ始めていない年度）なら、その理由。次の年度なら、その場で始められる。 */
export function useDateProblem(date: string): ReactNode {
  const { years } = useWorkspace()
  const start = useStartNextYear()
  if (!date || years.some((y) => y.status === 'open' && y.startDate <= date && date <= y.endDate))
    return null
  const year = Number(date.slice(0, 4))
  const last = years[years.length - 1].year
  if (years.some((y) => y.year === year)) return `${year}年度は締めてあります`
  if (year !== last + 1)
    return year > last ? `${year}年度はまだ始めていません` : `${year}年度は、この帳簿にありません`
  return (
    <>
      {year}年度の日付です。
      <button type="button" className="btn-link" onClick={() => void start({ stay: true })}>
        {year}年度を始める
      </button>
    </>
  )
}
