import { useEffect, useState } from 'react'
import { Icon } from './Icon.js'

/** サーバに探しに行く検索欄。打ち終わりを待って反映する。 */
export function SearchBox({
  value,
  onChange,
  placeholder,
  label,
  width,
}: {
  value: string
  onChange: (q: string) => void
  placeholder: string
  label: string
  width: number
}) {
  const [text, setText] = useState(value)
  // 条件をまとめて外したときのように、欄の外から値が変わったら合わせる。
  const [from, setFrom] = useState(value)
  if (from !== value) {
    setFrom(value)
    setText(value)
  }
  useEffect(() => {
    if (text === value) return
    const timer = setTimeout(() => onChange(text), 250)
    return () => clearTimeout(timer)
  })
  return (
    // 並んだ部品が1行に収まらない幅では、折り返す前にこの欄が縮む。
    <span
      className="search"
      style={{ width, maxWidth: width, flex: `1 1 ${Math.min(width, 200)}px` }}
    >
      <Icon name="search" />
      <input
        type="search"
        value={text}
        placeholder={placeholder}
        aria-label={label}
        onChange={(e) => setText(e.target.value)}
      />
    </span>
  )
}
