import { useState } from 'react'
import { Icon } from '../ui/Icon.js'
import { saveFile } from '../ui/saveFile.js'

/** 表示中の内容を CSV で保存する。 */
export function CsvButton({
  path,
  filename,
  label = 'CSV',
}: {
  path: string
  filename: string
  label?: string
}) {
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    await saveFile(path, filename)
    setBusy(false)
  }
  return (
    <button type="button" className="btn csv-button" data-once disabled={busy} onClick={save}>
      <Icon name="download" />
      {label}
    </button>
  )
}
