import type { BulkEditResult } from '@kanean/shared'
import { useState, type FormEvent, type ReactNode, type RefObject } from 'react'
import { api, type EntryView } from '../api.js'
import { yen } from '../lib/format.js'
import { usedAccounts } from '../lib/journal.js'
import { shortTaxLabel } from '../lib/labels.js'
import {
  defaultTaxCategory,
  parseAccountKey,
  useAccountOptions,
  useCounterpartyOptions,
  useMasters,
} from '../lib/masters.js'
import { useWorkspace } from '../lib/workspace.js'
import { Combo } from '../ui/inputs.js'
import { Field } from '../ui/layout.js'
import { attempt, Dialog } from '../ui/overlay.js'
import { useProblems } from '../ui/problems.js'
import { CounterpartyDialog } from './CounterpartyDialog.js'
import { TaxCategorySelect } from './TaxCategorySelect.js'

export type BulkEditKind = 'account' | 'tax' | 'counterparty' | 'department'

interface Props {
  entries: readonly EntryView[]
  /** 仕訳帳を絞り込んでいる科目。変える科目の初めの値にする。 */
  filteredBy: string | null
  onDone: (result: BulkEditResult) => void
  onClose: () => void
}

/** 選んだ仕訳を、まとめて直す。 */
export const BulkEditDialog = ({ kind, ...props }: Props & { kind: BulkEditKind }) =>
  kind === 'account' ? (
    <ChangeAccount {...props} />
  ) : kind === 'tax' ? (
    <ChangeTax {...props} />
  ) : kind === 'counterparty' ? (
    <SetCounterparty {...props} />
  ) : (
    <SetDepartment {...props} />
  )

function ChangeAccount({ entries, filteredBy, onDone, onClose }: Props) {
  const { year } = useWorkspace()
  const masters = useMasters()
  const options = useAccountOptions()
  const used = usedAccounts(entries)
  /** 現金・預金や、カードの未払金。変えると、その口座の残高が明細と合わなくなる。 */
  const isFund = (key: string) => {
    const { accountId, subAccountId } = parseAccountKey(key)
    return (
      masters.accounts.find((a) => a.id === accountId)?.category === '現金及び預金' ||
      masters.subAccounts.some((s) => s.id === subAccountId && s.linkedAccountRef !== null)
    )
  }
  // 絞り込んでいる科目を変える。ほかには、口座の相手の科目が1つだけなら、それを変えることがほとんど。決められなければ、選んでもらう。
  const others = used.filter((a) => !isFund(a.key))
  const usual =
    used.find((a) => a.key === filteredBy) ??
    used.find((a) => filteredBy && a.key.startsWith(`${filteredBy}/`)) ??
    (others.length === 1 ? others[0] : null)
  const [from, setFrom] = useState<string | null>(usual?.key ?? null)
  const [to, setTo] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const source = used.find((a) => a.key === from)
  const taxLabel = (key: string) =>
    masters.taxCategories.find(
      (t) => t.id === defaultTaxCategory(masters, parseAccountKey(key), year.endDate),
    )?.label ?? '対象外'
  const tax = to && taxLabel(to)
  const problems = useProblems({
    from: from === null && '変える科目を選んでください',
    to: to === null ? '新しい科目を選んでください' : to === from && 'いまと同じ科目です',
  })
  return (
    <Frame
      problems={problems}
      title={`選んだ${entries.length}件のうち、科目を変える`}
      okLabel={source ? `${source.count}件の科目を変える` : '科目を変える'}
      send={() =>
        api.bulkEdit({
          ids: entries.map((e) => e.id),
          account: { from: parseAccountKey(from!), to: parseAccountKey(to!) },
          note: note.trim() || null,
        })
      }
      onDone={onDone}
      onClose={onClose}
    >
      <Field
        label="変える科目"
        error={problems.of('from')}
        hint={
          source &&
          `合計 ${yen(source.amount)}${isFund(source.key) ? '。口座の科目を変えると、明細の残高と合わなくなります' : ''}`
        }
      >
        <select
          value={from ?? ''}
          data-autofocus={from === null || undefined}
          onChange={(e) => setFrom(e.target.value)}
        >
          {from === null && <option value="">選んでください</option>}
          {used.map((a) => (
            <option key={a.key} value={a.key}>
              {a.label}（{a.count}件）
            </option>
          ))}
        </select>
      </Field>
      <Field
        label="新しい科目"
        error={problems.of('to')}
        hint={
          tax && from && tax !== taxLabel(from)
            ? `自分で選んだもののほかは、税区分も「${shortTaxLabel(tax)}」に変わります`
            : undefined
        }
      >
        <Combo
          data-autofocus={from !== null || undefined}
          placeholder="名前・読み・ローマ字で探せます"
          value={to}
          options={options.filter((o) => o.key !== from)}
          onChange={setTo}
        />
      </Field>
      <Reason value={note} onChange={setNote} />
    </Frame>
  )
}

function ChangeTax({ entries, onDone, onClose }: Props) {
  const { year } = useWorkspace()
  const { taxCategories } = useMasters()
  /** 選んだ仕訳で使っている税区分と、その仕訳の件数。対象外は、どの仕訳にもある口座の行のものなので出さない。 */
  const used = taxCategories
    .filter((t) => t.taxability !== 'out_of_scope')
    .map((t) => ({
      id: t.id,
      label: t.label,
      count: entries.filter((e) => e.lines.some((l) => l.taxCategoryId === t.id)).length,
    }))
    .filter((t) => t.count > 0)
  const [from, setFrom] = useState<number | null>(used.length === 1 ? used[0].id : null)
  const [to, setTo] = useState<number | null>(null)
  const [note, setNote] = useState('')
  const source = used.find((t) => t.id === from)
  const problems = useProblems({
    from:
      from === null &&
      (used.length === 0
        ? '選んだ仕訳に、税区分の付いた行がありません'
        : '変える税区分を選んでください'),
    to: to === null ? '新しい税区分を選んでください' : to === from && 'いまと同じ税区分です',
  })
  return (
    <Frame
      problems={problems}
      title={`選んだ${entries.length}件のうち、税区分を変える`}
      okLabel={source ? `${source.count}件の税区分を変える` : '税区分を変える'}
      send={() =>
        api.bulkEdit({
          ids: entries.map((e) => e.id),
          tax: { from: from!, to: to! },
          note: note.trim() || null,
        })
      }
      onDone={onDone}
      onClose={onClose}
    >
      <Field label="変える税区分" error={problems.of('from')}>
        <select
          value={from ?? ''}
          data-autofocus={from === null || undefined}
          onChange={(e) => setFrom(Number(e.target.value))}
        >
          {from === null && <option value="">選んでください</option>}
          {used.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}（{t.count}件）
            </option>
          ))}
        </select>
      </Field>
      <Field
        label="新しい税区分"
        error={problems.of('to')}
        hint="税額は、新しい税区分で計算し直します"
      >
        <TaxCategorySelect
          usedOnly
          data-autofocus={from !== null || undefined}
          date={year.endDate}
          value={to}
          onChange={setTo}
        />
      </Field>
      <Reason value={note} onChange={setNote} />
    </Frame>
  )
}

function SetCounterparty({ entries, onDone, onClose }: Props) {
  const options = useCounterpartyOptions()
  const [to, setTo] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [adding, setAdding] = useState<string | null>(null)
  const id = to === 'none' ? null : Number(to)
  const problems = useProblems({ to: to === null && '取引先を選んでください' })
  return (
    <>
      <Frame
        problems={problems}
        title={`${entries.length}件の仕訳に取引先を付ける`}
        okLabel={to === 'none' ? '取引先を外す' : `${entries.length}件に付ける`}
        send={() =>
          api.bulkEdit({
            ids: entries.map((e) => e.id),
            counterpartyId: id,
            note: note.trim() || null,
          })
        }
        onDone={onDone}
        onClose={onClose}
      >
        <Field
          label="取引先"
          error={problems.of('to')}
          hint={to === null ? undefined : replaced(entries, 'counterparty', id)}
        >
          <Combo
            data-autofocus
            placeholder="取引先を選ぶ"
            value={to}
            options={[
              ...options,
              { key: 'none', label: '（取引先を外す）', search: '外す はずす hazusu なし' },
            ]}
            create={{ label: '取引先に追加', onSelect: setAdding }}
            onChange={setTo}
          />
        </Field>
        <Reason value={note} onChange={setNote} />
      </Frame>
      {adding !== null && (
        <CounterpartyDialog
          name={adding}
          onSaved={(saved) => setTo(String(saved))}
          onClose={() => setAdding(null)}
        />
      )}
    </>
  )
}

function SetDepartment({ entries, onDone, onClose }: Props) {
  const { departments } = useMasters()
  const [to, setTo] = useState('')
  const [note, setNote] = useState('')
  const id = to === 'none' ? null : Number(to)
  const problems = useProblems({ to: to === '' && '部門を選んでください' })
  return (
    <Frame
      problems={problems}
      title={`${entries.length}件の仕訳に部門を付ける`}
      okLabel={to === 'none' ? '部門を外す' : `${entries.length}件に付ける`}
      send={() =>
        api.bulkEdit({ ids: entries.map((e) => e.id), departmentId: id, note: note.trim() || null })
      }
      onDone={onDone}
      onClose={onClose}
    >
      <Field
        label="部門"
        error={problems.of('to')}
        hint={to === '' ? undefined : replaced(entries, 'department', id)}
      >
        <select data-autofocus value={to} onChange={(e) => setTo(e.target.value)}>
          <option value="">部門を選ぶ</option>
          {departments.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
          <option value="none">（部門を外す）</option>
        </select>
      </Field>
      <Reason value={note} onChange={setNote} />
    </Frame>
  )
}

/** もう別のもの（id 以外）が付いている仕訳があれば、それが変わることを断る。 */
function replaced(
  entries: readonly EntryView[],
  what: 'counterparty' | 'department',
  id: number | null,
): string | undefined {
  const others = entries
    .map((e) =>
      e.lines
        .filter((l) => l[`${what}Id`] !== null && l[`${what}Id`] !== id)
        .map((l) => l[`${what}Name`]),
    )
    .filter((names) => names.length > 0)
  if (others.length === 0) return undefined
  const names = [...new Set(others.flat())]
  return `うち${others.length}件は、いまの${what === 'counterparty' ? '取引先' : '部門'}（${names.slice(0, 3).join('・')}${names.length > 3 ? 'など' : ''}）から変わります`
}

const Reason = ({ value, onChange }: { value: string; onChange: (note: string) => void }) => (
  <Field label="直した理由（変更の履歴に残ります）">
    <input
      value={value}
      placeholder="なくてもかまいません"
      onChange={(e) => onChange(e.target.value)}
    />
  </Field>
)

function Frame({
  title,
  okLabel,
  problems,
  send,
  onDone,
  onClose,
  children,
}: {
  title: string
  okLabel: string
  problems: { form: RefObject<HTMLFormElement | null>; stop: () => boolean }
  send: () => Promise<BulkEditResult>
  onDone: (result: BulkEditResult) => void
  onClose: () => void
  children: ReactNode
}) {
  const [busy, setBusy] = useState(false)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (problems.stop()) return
    setBusy(true)
    await attempt(async () => {
      onDone(await send())
      onClose()
    })
    setBusy(false)
  }
  return (
    <Dialog
      title={title}
      onClose={onClose}
      foot={
        <>
          <button type="button" className="btn" onClick={onClose}>
            キャンセル
          </button>
          <button type="submit" form="bulk-edit" className="btn btn-primary" disabled={busy}>
            {okLabel}
          </button>
        </>
      }
    >
      <form ref={problems.form} id="bulk-edit" className="stack" onSubmit={submit}>
        {children}
      </form>
    </Dialog>
  )
}
