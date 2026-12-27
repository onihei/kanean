import { useEffect, useState } from 'react'
import { api, type AppMode } from '../api.js'
import { BookDrop } from '../components/BookDrop.js'
import { JournalDrop } from '../components/journalImport/JournalDrop.js'
import { Icon } from '../ui/Icon.js'
import { Field } from '../ui/layout.js'
import { attempt } from '../ui/overlay.js'
import { Welcome } from '../ui/Welcome.js'

/** 最初の会計年度を決める。年度が無いうちは帳簿に何も入れられないので、決めるまで先へ進めない。 */
export function FiscalYearSetup({
  mode,
  onDone,
  onMovedIn,
  back,
}: {
  mode: AppMode
  onDone: () => Promise<void>
  /** 書き出した帳簿を取り込んだ。代わりにそちらを使う。 */
  onMovedIn: (bookId: string) => Promise<void>
  back: { label: string; go: () => void }
}) {
  const [year, setYear] = useState<number | null>(null)
  const [suggested, setSuggested] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    api
      .suggestedFiscalYear()
      .catch(() => new Date().getFullYear())
      .then((y) => {
        setSuggested(y)
        setYear(y)
      })
  }, [])

  const start = async () => {
    if (year == null) return
    setBusy(true)
    if (await attempt(() => api.createInitialFiscalYear(year))) await onDone()
    setBusy(false)
  }

  return (
    <Welcome
      title="どの年の帳簿から始めますか？"
      lead="個人事業の会計年度は、1月1日から12月31日までです。次の年度は、いつでも続けて始められます。"
    >
      <section className="stack">
        <Field
          label="最初の会計年度"
          hint={
            year == null
              ? undefined
              : `${year}年分の確定申告（${year + 1}年の2〜3月に提出）に使う帳簿です`
          }
          style={{ maxWidth: 380 }}
        >
          <select
            value={year ?? ''}
            disabled={suggested == null}
            onChange={(e) => setYear(Number(e.target.value))}
          >
            {suggested != null &&
              [1, 0, -1, -2, -3].map((d) => (
                <option key={d} value={suggested + d}>
                  {suggested + d}年（1月1日〜12月31日）
                </option>
              ))}
          </select>
        </Field>
        <button
          type="button"
          className="btn btn-primary"
          style={{ alignSelf: 'flex-start' }}
          disabled={year == null || busy}
          onClick={start}
        >
          この年度で始める
        </button>
      </section>
      <section className="stack from-other">
        <h2>ほかの会計ソフトから移るとき</h2>
        <p className="sub">
          前のソフトで書き出した仕訳帳（CSV）を取り込むと、その年の帳簿ができます。何年分でも、まとめて取り込めます。
        </p>
        <JournalDrop onImported={() => void onDone()} />
      </section>
      <section className="stack from-other">
        <h2>別のパソコンの Kanean から移るとき</h2>
        <p className="sub">
          前のパソコンで、設定の「データの保管」にある「すべて書き出す」を押すと、zip
          ができます。取り込むと、仕訳も証憑もそのまま、続きから使えます。
        </p>
        <BookDrop mode={mode} onImported={(r) => onMovedIn(r.bookId)} />
      </section>
      <button type="button" className="back" onClick={back.go}>
        <Icon name="left" size={13} />
        {back.label}
      </button>
    </Welcome>
  )
}
