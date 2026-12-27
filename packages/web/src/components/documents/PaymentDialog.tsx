import { useMemo, useState, type FormEvent } from 'react'
import {
  explainShort,
  shortMessage,
  yen as toYen,
  type BookedPayment,
  type PaidShort,
  type PaymentDefaults,
} from '@kanean/shared'
import { api, type DocumentView } from '../../api.js'
import { monthDay } from '../../lib/date.js'
import { headline } from '../../lib/documents.js'
import { yen } from '../../lib/format.js'
import { shortCompany } from '../../lib/labels.js'
import { accountKey, accountOptions, parseAccountKey, useMasters } from '../../lib/masters.js'
import { useQuery } from '../../lib/query.js'
import { Combo, DateInput, MoneyInput } from '../../ui/inputs.js'
import { Callout, Field, Loaded } from '../../ui/layout.js'
import { attempt, Dialog, toast } from '../../ui/overlay.js'
import { useProblems } from '../../ui/problems.js'

/** 請求書の入金を記録する。もう仕訳に入っている入金があれば、二重に入れずに結び付ける。 */
export function PaymentDialog({ doc, onClose }: { doc: DocumentView; onClose: () => void }) {
  const query = useQuery(`documentPayment/${doc.id}`, null, () => api.documentPayment(doc.id), true)
  const [fresh, setFresh] = useState(false)
  const booked = query.data?.booked ?? null
  return (
    <Dialog
      title="入金を記録する"
      onClose={onClose}
      foot={
        <>
          <button type="button" className="btn" onClick={onClose}>
            キャンセル
          </button>
          <button
            type="submit"
            form="document-payment"
            className="btn btn-primary"
            disabled={!query.data}
          >
            {booked && !fresh ? '入金済みにする' : '記録する'}
          </button>
        </>
      }
    >
      <Loaded query={query}>
        {(initial) => (
          <div className="stack">
            <p>
              {[doc.counterpartyName, doc.docNo && `請求書 ${doc.docNo}`]
                .filter(Boolean)
                .join('　')}
              <br />
              請求額 <b>{yen(headline(doc))}</b>
            </p>
            {booked && <Ways booked={booked} fresh={fresh} onChoose={setFresh} />}
            {booked && !fresh ? (
              <LinkForm doc={doc} booked={booked} onClose={onClose} />
            ) : (
              <PaymentForm doc={doc} initial={initial} onClose={onClose} />
            )}
          </div>
        )}
      </Loaded>
    </Dialog>
  )
}

/** もう仕訳に入っている入金を使うか、新しく記録するか。 */
function Ways({
  booked,
  fresh,
  onChoose,
}: {
  booked: BookedPayment
  fresh: boolean
  onChoose: (fresh: boolean) => void
}) {
  const choices = [
    {
      fresh: false,
      name: 'もう仕訳に入っている入金と結び付ける',
      note: `${monthDay(booked.date)}　${booked.description ?? '（摘要なし）'}`,
    },
    { fresh: true, name: 'ほかの入金を、新しく記録する', note: null },
  ]
  return (
    <div className="methods" role="radiogroup" aria-label="入金の記録のしかた">
      {choices.map((c) => (
        <label key={c.name}>
          <input
            type="radio"
            name="payment-way"
            checked={fresh === c.fresh}
            onChange={() => onChoose(c.fresh)}
          />
          <span className="grow">
            {c.name}
            {c.note && <span className="small sub">{c.note}</span>}
          </span>
        </label>
      ))}
    </div>
  )
}

const received = (doc: DocumentView, amount: number): string =>
  `${shortCompany(doc.counterpartyName ?? '取引先')} ${yen(amount)}`

function LinkForm({
  doc,
  booked,
  onClose,
}: {
  doc: DocumentView
  booked: BookedPayment
  onClose: () => void
}) {
  const save = (e: FormEvent) => {
    e.preventDefault()
    void attempt(async () => {
      const { amount, logId } = await api.linkDocumentPayment(doc.id, booked.entryId)
      const undo = async () => {
        await api.uncollectDocument(doc.id, true)
        if (logId !== null) await api.bulkRevert([logId])
      }
      toast(`${received(doc, amount)}の入金と結び付けて、入金済みにしました`, {
        label: '元に戻す',
        onSelect: () => void attempt(undo, '入金待ちに戻しました'),
      })
      onClose()
    })
  }
  return (
    <form id="document-payment" onSubmit={save}>
      <p className="small sub">
        仕訳は増やしません。請求書を入金済みにし、仕訳に取引先が付いていなければ付けます。
      </p>
    </form>
  )
}

/** 差し引かれた分を、どの科目に入れるか。 */
function cutText({ withholding, fee }: PaidShort): string | null {
  if (withholding + fee === 0) return null
  const parts = [
    { name: '源泉徴収された所得税', account: '事業主貸／源泉所得税', amount: withholding },
    { name: '振込手数料', account: '支払手数料', amount: fee },
  ].filter((p) => p.amount > 0)
  return `差額の${yen(withholding + fee)}は、${parts.map((p) => `${p.name}${parts.length > 1 ? ` ${yen(p.amount)}` : ''}（${p.account}）`).join('と')}として記帳します。`
}

function PaymentForm({
  doc,
  initial,
  onClose,
}: {
  doc: DocumentView
  initial: PaymentDefaults
  onClose: () => void
}) {
  const masters = useMasters()
  const options = useMemo(
    () => accountOptions(masters, (a) => a.category === '現金及び預金'),
    [masters],
  )
  const [date, setDate] = useState(initial.paymentDate ?? '')
  const [amount, setAmount] = useState<number | null>(initial.amount)
  const [account, setAccount] = useState<string | null>(accountKey(initial))
  const due = toYen(headline(doc))
  const over = (amount ?? 0) - due
  const short = amount ? explainShort(due, toYen(amount), (doc.withholdingTotal ?? 0) > 0) : null
  const problems = useProblems({
    date: !date && '実際に入金された日を入れてください',
    amount: !amount
      ? '入金された額を入れてください'
      : over > 0
        ? `請求額より${yen(over)}多くなっています`
        : !short && shortMessage(due, toYen(amount)),
    account: !account && '入金された口座を選んでください',
  })
  const linked =
    account &&
    masters.subAccounts.find((s) => s.id === parseAccountKey(account).subAccountId)
      ?.linkedAccountRef

  const save = async () => {
    if (problems.stop() || !date || !amount || !account) return
    const ok = await attempt(() =>
      api.collectDocument(doc.id, {
        paymentDate: date,
        amount: toYen(amount),
        ...parseAccountKey(account),
      }),
    )
    if (!ok) return
    toast(`${received(doc, amount)}の入金を記録しました`, {
      label: '元に戻す',
      onSelect: () => void attempt(() => api.uncollectDocument(doc.id), '入金待ちに戻しました'),
    })
    onClose()
  }
  return (
    <form
      ref={problems.form}
      id="document-payment"
      className="stack"
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      <div className="grid-2">
        <Field
          label="入金日"
          error={problems.of('date')}
          hint={
            initial.paymentDate === null
              ? `支払期限（${monthDay(doc.dueDate!)}）を過ぎています`
              : undefined
          }
        >
          <DateInput data-autofocus value={date} onChange={setDate} />
        </Field>
        <Field label="入金された額" error={problems.of('amount')}>
          <span className="with-suffix">
            <MoneyInput value={amount} onChange={setAmount} />円
          </span>
        </Field>
        <div className="wide">
          <Field label="入金された口座" error={problems.of('account')}>
            <Combo value={account} options={options} onChange={setAccount} />
          </Field>
        </div>
      </div>
      <p className="small sub">
        {(short && cutText(short)) ?? '売掛金を減らし、口座の残高を増やします。'}
      </p>
      {linked && (
        <Callout kind="info">
          この口座は明細を取り込んでいます。入金が取り込まれると「取込と確認」で請求書と結び付くので、ふつうはここで記録する必要はありません。
        </Callout>
      )}
    </form>
  )
}
