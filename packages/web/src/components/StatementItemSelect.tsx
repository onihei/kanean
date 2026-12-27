import type { StatementItemView } from '../api.js'

/** 決算書のどの科目に載せるかを選ぶ欄。分類ごとにまとめる。 */
export function StatementItemSelect({
  items,
  orBlank = false,
  value,
  onChange,
  ...rest
}: {
  items: readonly StatementItemView[]
  /** 決算書の経費の空欄の行に、科目の名前のまま載せることも選べるようにする（そのときの値は null）。 */
  orBlank?: boolean
  value: number | null
  onChange: (id: number | null) => void
} & Omit<React.ComponentProps<'select'>, 'value' | 'onChange'>) {
  return (
    <select
      {...rest}
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}
    >
      {orBlank && <option value="">決算書の経費の空いている行に、この名前で出す</option>}
      {[...Map.groupBy(items, (i) => i.category)].map(([category, group]) => (
        <optgroup key={category} label={category}>
          {group.map((i) => (
            <option key={i.id} value={i.id}>
              {i.name}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  )
}
