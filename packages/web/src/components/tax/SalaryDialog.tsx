import { yen, type Salary } from '@kanean/shared'
import { useState } from 'react'
import { MoneyInput } from '../../ui/inputs.js'
import { Field } from '../../ui/layout.js'
import { Dialog } from '../../ui/overlay.js'
import { useProblems } from '../../ui/problems.js'

/** 源泉徴収票1枚。欄は、源泉徴収票の上から並んでいる順。 */
export function SalaryDialog({
  slip,
  onSave,
  onClose,
}: {
  slip: Salary | null
  onSave: (slip: Salary) => Promise<boolean>
  onClose: () => void
}) {
  const [payer, setPayer] = useState(slip?.payer ?? '')
  const [payerAddress, setPayerAddress] = useState(slip?.payerAddress ?? '')
  const [revenue, setRevenue] = useState<number | null>(slip?.revenue ?? null)
  const [withholding, setWithholding] = useState<number | null>(slip?.withholding ?? null)
  const [socialInsurance, setSocialInsurance] = useState<number | null>(
    slip?.socialInsurance ?? null,
  )
  const [adjusted, setAdjusted] = useState(slip?.adjusted ?? false)
  const [busy, setBusy] = useState(false)

  const problems = useProblems({
    revenue: !revenue
      ? '支払金額を入れてください'
      : (withholding ?? 0) + (socialInsurance ?? 0) > revenue &&
        '源泉徴収税額と社会保険料の合計が、支払金額を超えています',
    payer: payer.trim() === '' && '支払者の名前を入れてください',
  })

  const save = async () => {
    if (busy || problems.stop() || !revenue) return
    setBusy(true)
    const ok = await onSave({
      payer: payer.trim(),
      payerAddress: payerAddress.trim() || null,
      revenue: yen(revenue),
      withholding: yen(withholding ?? 0),
      socialInsurance: yen(socialInsurance ?? 0),
      adjusted,
    })
    setBusy(false)
    if (ok) onClose()
  }

  return (
    <Dialog
      title={slip ? '源泉徴収票を直す' : '源泉徴収票を入れる'}
      onClose={onClose}
      foot={
        <>
          <button type="button" className="btn" onClick={onClose}>
            キャンセル
          </button>
          <button type="submit" form="salary-slip" className="btn btn-primary" disabled={busy}>
            保存
          </button>
        </>
      }
    >
      <form
        ref={problems.form}
        id="salary-slip"
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <div className="grid-2">
          <Field label="支払金額" error={problems.of('revenue')}>
            <span className="with-suffix">
              <MoneyInput data-autofocus value={revenue} onChange={setRevenue} />円
            </span>
          </Field>
          <Field label="源泉徴収税額">
            <span className="with-suffix">
              <MoneyInput placeholder="0" value={withholding} onChange={setWithholding} />円
            </span>
          </Field>
          <Field label="社会保険料等の金額">
            <span className="with-suffix">
              <MoneyInput placeholder="0" value={socialInsurance} onChange={setSocialInsurance} />円
            </span>
          </Field>
          <Field label="支払者の名前" error={problems.of('payer')} style={{ gridColumn: '1 / -1' }}>
            <input value={payer} onChange={(e) => setPayer(e.target.value)} />
          </Field>
          <Field
            label="支払者の所在地"
            hint="確定申告書の第二表に書きます"
            style={{ gridColumn: '1 / -1' }}
          >
            <input value={payerAddress} onChange={(e) => setPayerAddress(e.target.value)} />
          </Field>
          <label className="check wide">
            <input
              type="checkbox"
              checked={adjusted}
              onChange={(e) => setAdjusted(e.target.checked)}
            />
            勤め先で年末調整が済んでいる
          </label>
        </div>
        <p className="note">
          同じ年に転職して、いまの勤め先が前の勤め先の分も合わせて年末調整しているときは、いまの勤め先の1枚だけを入れます。
        </p>
      </form>
    </Dialog>
  )
}
