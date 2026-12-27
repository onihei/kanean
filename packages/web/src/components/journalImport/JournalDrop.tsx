import { useState } from 'react'
import { FileDrop } from '../../ui/FileDrop.js'
import { CSV_ACCEPT } from '../review/CsvDialogs.js'
import { JournalImportDialog } from './JournalImportDialog.js'

/** ほかの会計ソフトの仕訳帳（CSV）を渡すところ。渡すと、中身を確かめて取り込む窓が開く。 */
export function JournalDrop({
  onImported,
}: {
  /** 仕訳を取り込み、窓を閉じたとき。 */ onImported: () => void
}) {
  const [file, setFile] = useState<File | null>(null)
  const [reading, setReading] = useState(false)
  return (
    <>
      <FileDrop
        label="仕訳帳の CSV を選ぶか、ここに置く"
        accept={CSV_ACCEPT}
        kinds="CSV ファイル"
        icon="upload"
        multiple={false}
        className="tall"
        busy={reading}
        busyLabel="読み取っています…"
        onFiles={([f]) => {
          setFile(f)
          setReading(true)
        }}
      />
      {file && (
        <JournalImportDialog
          file={file}
          onReady={() => setReading(false)}
          onClose={(imported) => {
            setFile(null)
            if (imported) onImported()
          }}
        />
      )}
    </>
  )
}
