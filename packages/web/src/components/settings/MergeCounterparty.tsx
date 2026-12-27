import { useState } from 'react'
import { api, type Counterparty } from '../../api.js'
import { useCounterpartyOptions } from '../../lib/masters.js'
import { Combo } from '../../ui/inputs.js'
import { Field } from '../../ui/layout.js'
import { attempt, Dialog } from '../../ui/overlay.js'
import { useProblems } from '../../ui/problems.js'

/** 2つに分かれて登録された同じ取引先を、1つにまとめる。 */
export function MergeCounterparty({ from, onClose }: { from: Counterparty; onClose: () => void }) {
  const options = useCounterpartyOptions().filter((o) => o.key !== String(from.id))
  const [into, setInto] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const name = options.find((o) => o.key === into)?.label
  const problems = useProblems({ into: into === null && 'まとめる先を選んでください' })
  const merge = async () => {
    if (problems.stop()) return
    setBusy(true)
    if (
      await attempt(
        () => api.mergeCounterparties(from.id, Number(into)),
        `「${from.name}」を「${name}」にまとめました`,
      )
    )
      onClose()
    setBusy(false)
  }
  return (
    <Dialog
      title={`「${from.name}」をほかの取引先にまとめる`}
      onClose={onClose}
      foot={
        <>
          <button type="button" className="btn" onClick={onClose}>
            キャンセル
          </button>
          <button type="submit" form="merge" className="btn btn-primary" disabled={busy}>
            まとめる
          </button>
        </>
      }
    >
      <form
        ref={problems.form}
        id="merge"
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          void merge()
        }}
      >
        <Field label="まとめる先" error={problems.of('into')}>
          <Combo
            data-autofocus
            placeholder="名前・読み・ローマ字で探せます"
            value={into}
            options={options}
            onChange={setInto}
          />
        </Field>
        <p className="sub">
          「{from.name}」の仕訳・請求書・売掛金などの残高を、すべて
          {name ? `「${name}」` : 'まとめる先'}
          に移します。金額は変わりません。締めた年度の分も移します。
        </p>
        <p className="warn-text">まとめたあとで、2つに分け直すことはできません。</p>
      </form>
    </Dialog>
  )
}
