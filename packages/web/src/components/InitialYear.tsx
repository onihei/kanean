import { useEffect, useState } from 'react'
import { api } from '../api.js'
import { useWorkspace } from '../lib/workspace.js'
import { Field } from '../ui/layout.js'
import { attempt, Dialog } from '../ui/overlay.js'

/** はじめに始める年度のおすすめ（決算の時期なら前の年）。届くまでは null。 */
export function useSuggestedYear(): number | null {
  const [year, setYear] = useState<number | null>(null)
  useEffect(() => {
    let alive = true
    void api
      .suggestedFiscalYear()
      .catch(() => new Date().getFullYear())
      .then((y) => alive && setYear(y))
    return () => {
      alive = false
    }
  }, [])
  return year
}

/** 帳簿を始める年度を選ぶ欄。suggested の前後から選ぶ。 */
export function InitialYearField({
  value,
  suggested,
  onChange,
}: {
  value: number | null
  suggested: number | null
  onChange: (year: number) => void
}) {
  const years = suggested === null ? [] : [1, 0, -1, -2, -3].map((d) => suggested + d)
  return (
    <Field
      label="最初の会計年度"
      hint={
        value === null
          ? undefined
          : `${value}年分の確定申告（${value + 1}年の2〜3月に提出）に使う帳簿です`
      }
      style={{ maxWidth: 380 }}
    >
      <select
        data-autofocus
        value={value ?? ''}
        disabled={suggested === null}
        onChange={(e) => onChange(Number(e.target.value))}
      >
        {[...new Set([...years, ...(value === null ? [] : [value])])]
          .sort((a, b) => b - a)
          .map((year) => (
            <option key={year} value={year}>
              {year}年（1月1日〜12月31日）
            </option>
          ))}
      </select>
    </Field>
  )
}

/** まだ何も入れていない最初の年度を、別の年にする。 */
export function RestartYearDialog({ onClose }: { onClose: () => void }) {
  const { year: current, reloadYears } = useWorkspace()
  const suggested = useSuggestedYear()
  const [year, setYear] = useState(current.year)
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    if (await attempt(() => api.moveInitialFiscalYear(year), `${year}年度から始めます`)) {
      onClose()
      await reloadYears()
    }
    setBusy(false)
  }
  return (
    <Dialog
      title="始める年度を選び直す"
      onClose={onClose}
      foot={
        <>
          <button type="button" className="btn" onClick={onClose}>
            キャンセル
          </button>
          <button type="submit" form="restart" className="btn btn-primary" disabled={busy}>
            この年度で始める
          </button>
        </>
      }
    >
      <form
        id="restart"
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <InitialYearField value={year} suggested={suggested} onChange={setYear} />
        <p className="sub">
          {current.year}
          年度には、まだ何も入っていません。青色か白色か・消費税の計算方法や、事業者情報・口座の設定は、そのまま残ります。
        </p>
      </form>
    </Dialog>
  )
}
