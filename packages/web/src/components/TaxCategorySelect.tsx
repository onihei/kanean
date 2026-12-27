import { FOOD_RATE_CUT } from '@kanean/shared'
import { useRef, useState } from 'react'
import type { TaxCategory } from '../api.js'
import { accountKey, useMasters, usualTaxCategories, type AccountRef } from '../lib/masters.js'

const GROUPS: { label: string; match: (t: TaxCategory) => boolean }[] = [
  { label: '仕入・経費', match: (t) => t.direction === 'purchase' && t.adjustment === 'none' },
  {
    label: '売上',
    match: (t) => t.direction === 'sale' && t.adjustment === 'none' && !t.simplifiedCategory,
  },
  {
    label: '売上（事業区分を指定）',
    match: (t) => t.direction === 'sale' && t.adjustment === 'none' && !!t.simplifiedCategory,
  },
  { label: '返品・値引き・貸倒れ', match: (t) => t.adjustment !== 'none' },
]
const MORE = 'more'

/**
 * 税区分を選ぶ欄。全部で40近くあるので、科目が分かっていれば、その科目でふつうに使うものだけを出す。
 * 残りは「ほかの税区分」を選ぶと、使う場面ごとにまとめて並ぶ。
 */
export function TaxCategorySelect({
  date,
  account,
  value,
  onChange,
  emptyLabel,
  usedOnly = false,
  ...rest
}: {
  /** 取引の日。飲食料品の 1% は、始まってからの日付でだけ選べる。 */
  date: string
  /** どの科目の税区分か。 */
  account?: AccountRef | null
  /** null は、まだ選んでいないとき。 */
  value: number | null
  onChange: (id: number | null) => void
  /** 選ばないことを許すときの、その名前（絞り込みの「すべて」など）。 */
  emptyLabel?: string
  /** 仕訳に使ったことのあるものだけを先に出す（絞り込み）。残りは「ほかの税区分」から。 */
  usedOnly?: boolean
} & Omit<React.ComponentProps<'select'>, 'value' | 'onChange'>) {
  const masters = useMasters()
  const select = useRef<HTMLSelectElement>(null)
  // 「ほかの税区分」を押した科目。科目を選び直したら、また短い一覧に戻る。
  const [full, setFull] = useState<string | null>(null)
  const key = account ? accountKey(account) : usedOnly ? 'used' : null
  const taxCategories = masters.taxCategories.filter(
    (t) => t.rate !== 1 || date >= FOOD_RATE_CUT.from || t.id === value,
  )
  const known = account
    ? usualTaxCategories(masters, account, date)
    : usedOnly
      ? taxCategories.filter((t) => t.used)
      : []
  const usual =
    key !== null && full !== key && (account || known.length > 0)
      ? new Set(known.map((t) => t.id))
      : null
  const option = (t: TaxCategory) => (
    <option key={t.id} value={t.id}>
      {t.label}
    </option>
  )
  return (
    <select
      {...rest}
      ref={select}
      title={taxCategories.find((t) => t.id === value)?.label}
      value={value ?? ''}
      onChange={(e) => {
        if (e.target.value !== MORE) return onChange(e.target.value ? Number(e.target.value) : null)
        setFull(key)
        // 並びが入れ替わってから、続けて選べるように開き直す。
        requestAnimationFrame(() => select.current?.showPicker())
      }}
    >
      {(emptyLabel || value == null) && <option value="">{emptyLabel}</option>}
      {usual ? (
        <>
          {taxCategories.filter((t) => usual.has(t.id) || t.id === value).map(option)}
          <hr />
          <option value={MORE}>ほかの税区分…</option>
        </>
      ) : (
        <>
          {taxCategories.filter((t) => !GROUPS.some((g) => g.match(t))).map(option)}
          {GROUPS.map((g) => (
            <optgroup key={g.label} label={g.label}>
              {taxCategories.filter(g.match).map(option)}
            </optgroup>
          ))}
        </>
      )}
    </select>
  )
}
