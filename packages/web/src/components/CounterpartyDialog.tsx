import { partnerKey, postalCode, registrationNumber } from '@kanean/shared'
import { useState } from 'react'
import { api, type Counterparty, type CounterpartyInput } from '../api.js'
import { TERM_MONTHS } from '../lib/documents.js'
import { useQuery } from '../lib/query.js'
import { Field } from '../ui/layout.js'
import { attempt, Dialog } from '../ui/overlay.js'
import { useProblems } from '../ui/problems.js'
import { RegistrationLink } from './RegistrationLink.js'

const HONORIFICS = ['御中', '様']

/** 取引先を追加する・直す。書類の宛名と支払期限、入金の突き合わせに使う。 */
export function CounterpartyDialog({
  counterparty: c,
  name = '',
  onSaved,
  onClose,
}: {
  /** 直す取引先。無ければ新しく登録する。 */
  counterparty?: Counterparty
  /** 新しく登録するときの、名前の初期値。 */
  name?: string
  onSaved?: (id: number) => void
  onClose: () => void
}) {
  const [form, setForm] = useState<CounterpartyInput>(() => ({
    name: c?.name ?? name,
    nameKana: c?.nameKana,
    honorific: c ? c.honorific : '御中',
    invoiceRegNo: c?.invoiceRegNo,
    zip: c?.zip,
    // 都道府県と番地は1つの欄にまとめる。
    prefecture: null,
    address1: `${c?.prefecture ?? ''}${c?.address1 ?? ''}`,
    address2: c?.address2,
    contactTitle: c?.contactTitle,
    contactName: c?.contactName,
    email: c?.email,
    phone: c?.phone,
    paymentTermMonth: c?.paymentTermMonth,
    paymentTermDay: c?.paymentTermDay,
    memo: c?.memo,
  }))
  const [busy, setBusy] = useState(false)
  const patch = (p: Partial<CounterpartyInput>) => setForm((f) => ({ ...f, ...p }))
  const text = (
    key:
      | 'nameKana'
      | 'invoiceRegNo'
      | 'zip'
      | 'address1'
      | 'address2'
      | 'contactTitle'
      | 'contactName'
      | 'email'
      | 'phone'
      | 'memo',
  ) => ({
    value: form[key] ?? '',
    onChange: (e: { target: { value: string } }) => patch({ [key]: e.target.value }),
  })
  const all = useQuery('counterparties', null, () => api.counterparties(true), true).data ?? []
  const key = partnerKey(form.name)
  const same =
    key !== '' && (!c || partnerKey(c.name) !== key)
      ? all.find((p) => p.id !== c?.id && partnerKey(p.name) === key)
      : undefined
  const problems = useProblems({
    name: !form.name.trim()
      ? '名前を入れてください'
      : same && `「${same.name}」は、もうあります。別の相手なら、支店名などを足してください`,
    invoiceRegNo:
      form.invoiceRegNo?.trim() && !registrationNumber(form.invoiceRegNo)
        ? '「T」と13桁の数字で入れてください'
        : null,
    zip: form.zip?.trim() && !postalCode(form.zip) ? '7桁の数字で入れてください' : null,
  })
  const save = async () => {
    if (busy || problems.stop()) return
    setBusy(true)
    let id = c?.id
    const ok = await attempt(
      async () => {
        if (id === undefined) id = (await api.createCounterparty(form)).id
        else await api.updateCounterparty(id, form)
      },
      c ? '取引先を直しました' : onSaved ? undefined : '取引先を追加しました',
    )
    setBusy(false)
    if (!ok || id === undefined) return
    onSaved?.(id)
    onClose()
  }
  return (
    <Dialog
      title={c ? '取引先を直す' : '取引先を追加'}
      onClose={onClose}
      foot={
        <>
          <button type="button" className="btn" onClick={onClose}>
            キャンセル
          </button>
          <button type="submit" form="counterparty" className="btn btn-primary" disabled={busy}>
            {c ? '保存' : '追加'}
          </button>
        </>
      }
    >
      <form
        ref={problems.form}
        id="counterparty"
        className="grid-2"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <span className="row wide name-fields">
          <Field label="名前" error={problems.of('name')} style={{ flex: 1 }}>
            <input
              data-autofocus
              value={form.name}
              placeholder="例 株式会社ミナト"
              onChange={(e) => patch({ name: e.target.value })}
            />
          </Field>
          <Field label="敬称" style={{ width: 84 }}>
            <select
              value={form.honorific ?? ''}
              onChange={(e) => patch({ honorific: e.target.value })}
            >
              {HONORIFICS.map((h) => (
                <option key={h}>{h}</option>
              ))}
              <option value="">なし</option>
            </select>
          </Field>
        </span>
        {same?.isActive && onSaved && !c && (
          <p className="wide sub">
            <button
              type="button"
              className="btn-link"
              onClick={() => {
                onSaved(same.id)
                onClose()
              }}
            >
              登録してある「{same.name}」を使う
            </button>
          </p>
        )}
        <Field label="フリガナ" hint="振込名義との突き合わせに使います">
          <input {...text('nameKana')} />
        </Field>
        <Field
          label="登録番号（インボイス）"
          error={problems.of('invoiceRegNo')}
          hint={<RegistrationLink regNo={form.invoiceRegNo} />}
        >
          <input {...text('invoiceRegNo')} placeholder="例 T1234567890123" />
        </Field>
        <Field label="郵便番号" error={problems.of('zip')}>
          <input {...text('zip')} placeholder="例 100-0001" />
        </Field>
        <Field label="支払条件">
          <span className="with-suffix">
            <select
              aria-label="支払条件の月"
              value={form.paymentTermMonth ?? ''}
              onChange={(e) =>
                patch(
                  e.target.value
                    ? {
                        paymentTermMonth: e.target.value,
                        paymentTermDay: form.paymentTermDay ?? '31',
                      }
                    : { paymentTermMonth: null, paymentTermDay: null },
                )
              }
            >
              <option value="">決めない</option>
              {TERM_MONTHS.map((label, i) => (
                <option key={label} value={String(i)}>
                  {label}
                </option>
              ))}
            </select>
            {form.paymentTermMonth && (
              <select
                aria-label="支払条件の日"
                value={form.paymentTermDay ?? ''}
                onChange={(e) => patch({ paymentTermDay: e.target.value })}
              >
                <option value="31">末日</option>
                {Array.from({ length: 28 }, (_, i) => (
                  <option key={i} value={String(i + 1)}>
                    {i + 1}日
                  </option>
                ))}
              </select>
            )}
          </span>
        </Field>
        <div className="wide">
          <Field label="住所">
            <input {...text('address1')} placeholder="例 東京都千代田区丸の内1-1-1" />
          </Field>
        </div>
        <div className="wide">
          <Field label="建物名・部屋番号">
            <input {...text('address2')} />
          </Field>
        </div>
        <Field label="担当者の部署・役職">
          <input {...text('contactTitle')} placeholder="例 経理部" />
        </Field>
        <Field label="担当者の氏名" hint="入れると、書類は担当者に宛てます">
          <input {...text('contactName')} />
        </Field>
        <Field label="メール">
          <input {...text('email')} type="email" />
        </Field>
        <Field label="電話">
          <input {...text('phone')} type="tel" />
        </Field>
        <div className="wide">
          <Field label="メモ">
            <input {...text('memo')} />
          </Field>
        </div>
      </form>
    </Dialog>
  )
}
