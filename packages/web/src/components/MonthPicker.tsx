import { useWorkspace } from '../lib/workspace.js'
import { moveChoice } from '../ui/layout.js'

/** 年度の月（YYYY-MM）。 */
export const monthsOf = (year: number): string[] =>
  Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`)

/** 見る月を選ぶ。null は年度の全体。 */
export function MonthPicker({
  value,
  onChange,
  allLabel = '通年',
}: {
  value: string | null
  onChange: (month: string | null) => void
  allLabel?: string
}) {
  const { year } = useWorkspace()
  return (
    <div className="months" role="radiogroup" aria-label="月" onKeyDown={moveChoice}>
      {[null, ...monthsOf(year.year)].map((m) => (
        <button
          key={m}
          type="button"
          role="radio"
          aria-checked={value === m}
          tabIndex={value === m ? 0 : -1}
          onClick={() => onChange(m)}
        >
          {m === null ? allLabel : `${Number(m.slice(5))}月`}
        </button>
      ))}
    </div>
  )
}
