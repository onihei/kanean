import { useState, type ReactNode } from 'react'
import { isPlainEnter } from '../../ui/inputs.js'
import { attempt, toast } from '../../ui/overlay.js'
import { SearchBox } from '../../ui/SearchBox.js'

/** 設定の1つの項目の見出し。 */
export function Section({
  title,
  lead,
  actions,
  children,
}: {
  title: string
  lead?: ReactNode
  actions?: ReactNode
  children: ReactNode
}) {
  return (
    <>
      <header className="section-head">
        <div className="grow">
          <h2>{title}</h2>
          {lead && <p className="lead">{lead}</p>}
        </div>
        {actions}
      </header>
      <div className="stack">{children}</div>
    </>
  )
}

/** 決めることを1つ。左に何を決めるか、右に選ぶところを置く。 */
export function SettingRow({
  title,
  note,
  children,
}: {
  title: ReactNode
  note?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="setting">
      <div>
        <b>{title}</b>
        {note && <p>{note}</p>}
      </div>
      {children}
    </div>
  )
}

/** マスタの一覧の上の、検索と「使わないもの」の出し入れ。 */
export function ListBar({
  q,
  onSearch,
  placeholder,
  all,
  onAll,
  unused,
  children,
}: {
  q: string
  onSearch: (q: string) => void
  placeholder: string
  all: boolean
  onAll: (all: boolean) => void
  unused: number
  children?: ReactNode
}) {
  return (
    <div className="toolbar">
      {children}
      <SearchBox
        value={q}
        onChange={onSearch}
        placeholder={placeholder}
        label="一覧を検索"
        width={230}
      />
      <span className="spacer" />
      {unused > 0 && (
        <label className="check">
          <input type="checkbox" checked={all} onChange={(e) => onAll(e.target.checked)} />
          使わないものも出す（{unused}）
        </label>
      )}
    </div>
  )
}

/** 名前だけで足せるマスタの、追加の行。送ったらすぐ欄を空け、続けて押しても二重に入れない。断られたら、書いた名前を戻す。 */
export function AddByName({
  what,
  onAdd,
  children,
}: {
  what: string
  onAdd: (name: string) => Promise<unknown>
  children?: ReactNode
}) {
  const [name, setName] = useState('')
  const add = async () => {
    if (!name.trim()) return
    setName('')
    if (!(await attempt(() => onAdd(name.trim())))) setName((typed) => typed || name)
  }
  return (
    <div className="add-row">
      <input
        value={name}
        placeholder={`新しい${what}の名前`}
        aria-label={`新しい${what}の名前`}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (isPlainEnter(e)) void add()
        }}
      />
      <button type="button" className="btn" disabled={!name.trim()} onClick={() => void add()}>
        追加
      </button>
      {children}
    </div>
  )
}

/** マスタを、入力の候補に出す・出さないを切り替える。押し間違えてもすぐ戻せるようにする。 */
export async function setUsed(
  name: string,
  used: boolean,
  set: (used: boolean) => Promise<unknown>,
): Promise<void> {
  if (!(await attempt(() => set(used)))) return
  toast(used ? `「${name}」をまた使えるようにしました` : `「${name}」を使わないことにしました`, {
    label: '元に戻す',
    key: 'used',
    onSelect: () => void attempt(() => set(!used)),
  })
}
