import { useRef, useState } from 'react'
import { Icon, type IconName } from './Icon.js'
import { toastError } from './overlay.js'

/** accept（拡張子か種類の並び）に当てはまるファイルか。 */
const fits = (accept: string, { name, type }: File): boolean =>
  accept.split(',').some((a) => (a.startsWith('.') ? name.toLowerCase().endsWith(a) : type === a))

/** ファイルを選ぶ、または放り込む場所。 */
export function FileDrop({
  label,
  accept,
  kinds,
  multiple = true,
  icon = 'clip',
  busy = false,
  busyLabel = '保存しています…',
  className = '',
  onFiles,
}: {
  label: string
  accept: string
  /** 受け付けるファイルの呼び名（「PDF か画像」など）。選ぶときは accept で絞れるが、放り込むときは何でも来る。 */
  kinds: string
  multiple?: boolean
  icon?: IconName
  busy?: boolean
  busyLabel?: string
  className?: string
  onFiles: (files: File[]) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const take = (list: FileList | null) => {
    const files = [...(list ?? [])]
    const wrong = files.find((f) => !fits(accept, f))
    if (wrong) toastError(new Error(`${wrong.name} は受け付けられません。${kinds}を選んでください`))
    else if (files.length > 0) onFiles(multiple ? files : [files[0]])
  }
  return (
    <button
      type="button"
      className={`file-drop ${over ? 'over ' : ''}${className}`}
      disabled={busy}
      onClick={() => input.current?.click()}
      onDragOver={(e) => {
        e.preventDefault()
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault()
        setOver(false)
        take(e.dataTransfer.files)
      }}
    >
      <Icon name={icon} />
      {busy ? busyLabel : label}
      <input
        ref={input}
        type="file"
        accept={accept}
        multiple={multiple}
        hidden
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => {
          take(e.target.files)
          e.target.value = '' // 同じファイルを続けて選べるように
        }}
      />
    </button>
  )
}
