import type { Institution, RegisteredService } from '@kanean/shared'
import { useState } from 'react'
import { api, type CsvLayout, type LinkedService } from '../../api.js'
import { FileDrop } from '../../ui/FileDrop.js'
import { Callout, Field, Loading, Seg } from '../../ui/layout.js'
import { attempt, Dialog, toastError } from '../../ui/overlay.js'
import { useProblems } from '../../ui/problems.js'
import { BookAccountField, useBookAccount } from './BookAccount.js'
import { CsvReadingView, useCsvReading } from './CsvReadingView.js'

const KINDS = [
  { value: 'bank', label: '銀行・電子マネー' },
  { value: 'card', label: 'クレジットカード' },
] as const

export const CSV_ACCEPT = '.csv,.tsv,.txt,text/csv,text/plain'

/** アプリが読み方を持たない銀行・カードを、CSV の読み方と一緒に追加する。 */
export function NewCsvServiceDialog({
  file,
  institution,
  onBack,
  onAdded,
  onClose,
}: {
  file: File
  /** 名前の一覧から選んだ銀行・カード。無ければ、名前と種類を入れてもらう。 */
  institution?: Institution
  onBack: () => void
  onAdded: (added: RegisteredService) => void
  onClose: () => void
}) {
  const { reading, error, change } = useCsvReading(file)
  /** 一覧に無い銀行・カードの名前。 */
  const [title, setTitle] = useState('')
  const [chosen, setKind] = useState<'bank' | 'card' | null>(null)
  const [busy, setBusy] = useState(false)
  const kind = institution?.kind ?? chosen ?? reading?.kind ?? 'bank'
  const book = useBookAccount(
    kind,
    institution
      ? [institution.name, ...(institution.former ? [institution.former] : [])]
      : title.trim()
        ? [title.trim()]
        : [],
  )
  const problems = useProblems({
    ...book.problems,
    title: !institution && !title.trim() && '名前を入れてください',
  })
  const add = async () => {
    if (problems.stop()) return
    setBusy(true)
    try {
      onAdded(
        await api.registerCsvService({
          name: (institution ? book.name : title).trim(),
          kind,
          layout: reading!.layout,
          institution: institution?.name,
          subAccountId: book.input.subAccountId,
        }),
      )
    } catch (e) {
      toastError(e)
      setBusy(false)
    }
  }
  return (
    <Dialog
      title={`${institution ? `${institution.name}の ` : ''}CSV の読み方を確かめる`}
      variant="modal wide"
      onClose={onClose}
      foot={
        <>
          <button type="button" className="btn" onClick={onBack}>
            戻る
          </button>
          <button
            type="submit"
            form="csv-service"
            className="btn btn-primary"
            disabled={busy || !reading?.result?.count}
          >
            追加して取り込む
          </button>
        </>
      }
    >
      <div className="stack csv-reading">
        <form
          ref={problems.form}
          id="csv-service"
          className="row"
          onSubmit={(e) => {
            e.preventDefault()
            void add()
          }}
        >
          {!institution && (
            <>
              <Field label="銀行・カードの名前" error={problems.of('title')} style={{ width: 240 }}>
                <input
                  data-autofocus
                  value={title}
                  placeholder="例 青葉信用金庫"
                  onChange={(e) => setTitle(e.target.value)}
                />
              </Field>
              <Field label="種類">
                <Seg label="種類" options={KINDS} value={kind} onChange={setKind} />
              </Field>
            </>
          )}
          <BookAccountField book={book} error={problems.of('account')} />
          {institution && book.fresh && (
            <Field label="帳簿での呼び名" error={problems.of('name')} style={{ width: 240 }}>
              <input
                data-autofocus
                value={book.name}
                placeholder={book.label}
                onChange={(e) => book.setName(e.target.value)}
              />
            </Field>
          )}
        </form>
        {error ? (
          <Callout kind="error">{error}</Callout>
        ) : reading ? (
          <CsvReadingView reading={reading} kind={kind} onChange={change} />
        ) : (
          <Loading />
        )}
      </div>
    </Dialog>
  )
}

/** 登録した読み方を直す。銀行が CSV の形を変えたときや、列を選び間違えたときに使う。 */
export function FixCsvDialog({
  service,
  file: given,
  onSaved,
  onClose,
}: {
  service: LinkedService
  file?: File
  onSaved?: () => void
  onClose: () => void
}) {
  const [file, setFile] = useState(given)
  if (file) return <FixReading service={service} file={file} onSaved={onSaved} onClose={onClose} />
  return (
    <Dialog
      title={`${service.label}の CSV の読み方を直す`}
      onClose={onClose}
      foot={
        <button type="button" className="btn" onClick={onClose}>
          キャンセル
        </button>
      }
    >
      <div className="stack">
        <FileDrop
          kinds="CSV ファイル"
          className="tall"
          icon="upload"
          accept={CSV_ACCEPT}
          multiple={false}
          label="新しい明細の CSV を選ぶか、ここに置く"
          onFiles={([f]) => setFile(f)}
        />
        <p className="muted small">列の意味を読み取り直して見せます。まだ取り込みません。</p>
      </div>
    </Dialog>
  )
}

/** 組込の読み方で読めない CSV を、列の意味を選んで1回だけ読む。 */
export function ReadCsvDialog({
  service,
  file,
  onRead,
  onClose,
}: {
  service: LinkedService
  file: File
  onRead: (layout: CsvLayout) => void
  onClose: () => void
}) {
  const { reading, error, change } = useCsvReading(file)
  return (
    <Dialog
      title={`${service.label}の CSV を、列を選んで読む`}
      variant="modal wide"
      onClose={onClose}
      foot={
        <>
          <button type="button" className="btn" onClick={onClose}>
            戻る
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!reading?.result?.count}
            onClick={() => onRead(reading!.layout)}
          >
            この読み方で取り込む
          </button>
        </>
      }
    >
      <div className="stack csv-reading">
        {error ? (
          <Callout kind="error">{error}</Callout>
        ) : reading ? (
          <CsvReadingView
            reading={reading}
            kind={service.kind === 'card' ? 'card' : 'bank'}
            onChange={change}
          />
        ) : (
          <Loading />
        )}
      </div>
    </Dialog>
  )
}

function FixReading({
  service,
  file,
  onSaved,
  onClose,
}: {
  service: LinkedService
  file: File
  onSaved?: () => void
  onClose: () => void
}) {
  const { reading, error, change } = useCsvReading(file)
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    const ok = await attempt(
      () =>
        api.updateImportFormat(Number(service.serviceKey.slice('format:'.length)), {
          layout: reading!.layout,
        }),
      'CSV の読み方を直しました',
    )
    setBusy(false)
    if (ok) (onSaved ?? onClose)()
  }
  return (
    <Dialog
      title={`${service.label}の CSV の読み方を直す`}
      variant="modal wide"
      onClose={onClose}
      foot={
        <>
          <button type="button" className="btn" onClick={onClose}>
            キャンセル
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || !reading?.result?.count}
            onClick={() => void save()}
          >
            この読み方にする
          </button>
        </>
      }
    >
      <div className="stack csv-reading">
        {error ? (
          <Callout kind="error">{error}</Callout>
        ) : reading ? (
          <CsvReadingView
            reading={reading}
            kind={service.kind === 'card' ? 'card' : 'bank'}
            onChange={change}
          />
        ) : (
          <Loading />
        )}
        <p className="muted small">
          取り込み済みの明細は変わりません。摘要の列を変えると、取り込み済みの期間をもう一度取り込んだときに、同じ取引を見分けられなくなります。
        </p>
      </div>
    </Dialog>
  )
}
