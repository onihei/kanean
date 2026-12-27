import type { JournalImportResult } from '@kanean/shared'
import { useEffect, useRef, useState } from 'react'
import { api } from '../../api.js'
import { useMasters } from '../../lib/masters.js'
import { Callout } from '../../ui/layout.js'
import { Dialog, toastError } from '../../ui/overlay.js'
import { Columns, ReadingView } from './ReadingView.js'
import { ResultView } from './ResultView.js'
import { targetOf, useJournalReading } from './useJournalReading.js'

/**
 * ほかの会計ソフトの仕訳帳を取り込む。読み取った中身と科目の入れ先を確かめてから入れ、入れたあとは同じ窓で次にすることを案内する。
 * 年度の無い帳簿でも使うので、開いている年度には触れない。
 */
export function JournalImportDialog({
  file,
  onReady,
  onClose,
}: {
  file: File
  /** 読み終えて、窓を出したとき。 */ onReady: () => void
  /** imported は、仕訳を取り込んだか。 */ onClose: (imported: boolean) => void
}) {
  const { preview, error, plan, targets, setTarget, change } = useJournalReading(file)
  const masters = useMasters()
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<JournalImportResult | null>(null)
  // 中身がそろってから窓を出す。先に枠だけを出すと、読み終えたときに窓の大きさが変わる。
  const ready = error !== '' || (preview !== null && masters.accounts.length > 0)
  const told = useRef(onReady)
  useEffect(() => {
    if (ready) told.current()
  }, [ready])
  if (!ready) return null

  if (result) {
    const close = () => onClose(true)
    return (
      <Dialog
        title={`${result.count.toLocaleString()}件の仕訳を取り込みました`}
        variant="modal wide"
        onClose={close}
        foot={
          <button
            type="button"
            className={result.years.some((y) => y.filed) ? 'btn' : 'btn btn-primary'}
            onClick={close}
          >
            閉じる
          </button>
        }
      >
        <ResultView result={result} onClose={close} />
      </Dialog>
    )
  }

  const cancel = () => onClose(false)
  const reading = preview?.reading ?? null
  const undecided = reading?.accounts.filter((a) => targetOf(targets, a) === null).length ?? 0
  const blocked = busy || !reading?.count || undecided > 0
  const run = async () => {
    setBusy(true)
    try {
      setResult(await api.importJournal(file, plan))
    } catch (e) {
      toastError(e)
    }
    setBusy(false)
  }
  return (
    <Dialog
      title="仕訳帳を取り込む"
      variant="modal wide"
      onClose={cancel}
      foot={
        <>
          {undecided > 0 && (
            <span className="grow sub small">
              入れ先の決まっていない科目が{undecided}つあります
            </span>
          )}
          <button type="button" className="btn" onClick={cancel}>
            やめる
          </button>
          <button
            type="submit"
            form="journal-import"
            className="btn btn-primary"
            disabled={blocked}
          >
            {busy
              ? '取り込んでいます…'
              : reading?.count
                ? `${reading.count.toLocaleString()}件を取り込む`
                : '取り込む'}
          </button>
        </>
      }
    >
      <form
        id="journal-import"
        className="stack journal-import"
        onSubmit={(e) => {
          e.preventDefault()
          if (!blocked) void run()
        }}
      >
        {error && <Callout kind="error">{error}</Callout>}
        {preview && (
          <>
            {reading && (
              <ReadingView
                file={file}
                reading={reading}
                plan={plan}
                targets={targets}
                onTarget={setTarget}
                onChange={change}
              />
            )}
            <Columns
              layout={plan.layout ?? preview.layout}
              sample={preview.sample}
              lacking={preview.lacking}
              onChange={(layout) => change({ layout })}
            />
          </>
        )}
      </form>
    </Dialog>
  )
}
