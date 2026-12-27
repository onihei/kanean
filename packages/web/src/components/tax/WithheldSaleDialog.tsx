import {
  explainWithheld,
  grossBeforeWithholding,
  TRANSFER_FEE_LIMIT,
  withheldSaleEntries,
  yen as toYen,
  type WithheldSaleLine,
} from '@kanean/shared'
import { useMemo, useState } from 'react'
import { api, type DraftView, type SplitLine, type WithholdingSaleInput } from '../../api.js'
import { monthDay, todayIso } from '../../lib/date.js'
import { yen, yenText } from '../../lib/format.js'
import {
  accountOptions,
  parseAccountKey,
  useCounterpartyOptions,
  useMasters,
} from '../../lib/masters.js'
import { useKept, usePaused, useQuery } from '../../lib/query.js'
import { useWorkspace } from '../../lib/workspace.js'
import { Combo, DateInput, MoneyInput } from '../../ui/inputs.js'
import { Callout, Field } from '../../ui/layout.js'
import { attempt, Dialog, toast } from '../../ui/overlay.js'
import { useProblems } from '../../ui/problems.js'
import { CounterpartyDialog } from '../CounterpartyDialog.js'
import { useDefaultDate } from '../EntryForm.js'
import { PlannedSlip } from '../PlannedSlip.js'
import { undoEntries } from '../undo.js'

/** 取り込んだ入金から分かっている、売上の額と支払者。 */
function guess({ suggestion, lines: [own] }: DraftView): {
  gross: number | null
  payer: string | null
} {
  const lines = suggestion?.kind === 'split' ? suggestion.lines : []
  const total = (side: 'debit' | 'credit') =>
    lines.reduce((sum, l) => (l.side === side ? sum + l.amount : sum), 0)
  // 前回の額のままの候補は、今回の入金と合わない。
  const fits = total('credit') - total('debit') === own.amount
  const payer = lines.find((l) => l.counterpartyId)?.counterpartyId
  return {
    gross: fits
      ? total('credit')
      : (grossBeforeWithholding(toYen(own.amount), 1000)?.gross ?? null),
    payer: payer ? String(payer) : null,
  }
}

/**
 * 源泉徴収されて振り込まれた売上を入れる。源泉徴収税額は、売上と入金の差から割り出す（通帳と必ず合う）。
 * deposit を渡すと、取り込んだその入金を売上の入金として確定する。無ければ、入金の仕訳も新しく作る。
 */
export function WithheldSaleDialog({
  deposit,
  onSave,
  onCollect,
  onClose,
}: {
  deposit?: DraftView
  onSave?: (input: WithholdingSaleInput) => Promise<void>
  /** 新しい売上にせず、売掛金の入金として確定する。 */
  onCollect?: (lines: readonly SplitLine[]) => Promise<void>
  onClose: () => void
}) {
  const { year } = useWorkspace()
  const masters = useMasters()
  const counterparties = useCounterpartyOptions()
  const banks = useMemo(
    () => accountOptions(masters, (a) => a.category === '現金及び預金'),
    [masters],
  )
  const known = useMemo(() => (deposit ? guess(deposit) : { gross: null, payer: null }), [deposit])
  const today = useDefaultDate(todayIso())
  const own = deposit?.lines[0]
  const [payer, setPayer] = useState(known.payer)
  const [gross, setGross] = useState(known.gross)
  const [received, setReceived] = useState<number | null>(own?.amount ?? null)
  /** 打ち直した源泉徴収税額。null なら売上と入金の差から割り出す。 */
  const [typed, setTyped] = useState<number | null>(null)
  const [date, setDate] = useState(deposit?.entryDate ?? today)
  const [finished, setFinished] = useState<string | null>(null)
  const [bank, setBank] = useKept<string | null>('withheld/bank', null)
  const [description, setDescription] = useState(deposit?.description ?? '')
  const [adding, setAdding] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  // 報酬は振り込まれることが多いので、預金の口座を先に入れておく。
  const usual = banks.filter((o) => !o.retired)
  const into =
    bank ??
    (
      usual.find((o) => o.label.startsWith('普通預金 ／')) ??
      usual.find((o) => o.label === '普通預金')
    )?.key ??
    null
  const place = own
    ? [own.accountName, own.subAccountName].filter(Boolean).join(' ／ ')
    : (banks.find((o) => o.key === into)?.label ?? '')
  const soldOn = finished ?? date
  const gap = gross !== null && received !== null ? gross - received : null
  const found =
    gross !== null && received !== null ? explainWithheld(toYen(gross), toYen(received)) : null
  const withholding = typed ?? found?.withholding ?? null
  const fee = gap !== null && withholding !== null ? gap - withholding : null

  /** 売上・源泉・手数料・入金が1円まで合っているか。 */
  const planned =
    gross &&
    withholding !== null &&
    fee !== null &&
    fee >= 0 &&
    fee <= TRANSFER_FEE_LIMIT &&
    soldOn <= date
      ? withheldSaleEntries({ gross, withholding, fee, finishedEarlier: soldOn < date })
      : null

  const problems = useProblems({
    payer: !payer && '取引先を選んでください',
    gross: !gross
      ? '売上の額を入れてください'
      : received && gross < received
        ? '入金された額より少なくなっています'
        : null,
    received: !received && '入金された額を入れてください',
    withholding:
      !gross || !received || gross < received
        ? null
        : withholding === null || fee === null
          ? '源泉徴収税額を入れてください'
          : fee < 0
            ? '売上と入金の差より大きくなっています'
            : fee > TRANSFER_FEE_LIMIT &&
              `売上と入金の差のうち、${yen(fee)}の理由が決まっていません`,
    date: !date && '入金日を入れてください',
    soldOn: !soldOn
      ? '仕事を終えた日を入れてください'
      : soldOn > date && '入金日より後になっています',
    into: !deposit && !into && '入金された口座を選んでください',
  })

  /** もう入れた売上の入金とみて、売掛金を減らす。 */
  const collect = async () => {
    if (busy || problems.stop(['payer', 'gross', 'withholding', 'soldOn'])) return
    setBusy(true)
    const ok = await attempt(async () => {
      const { left, lines } = await api.receivableCollection({
        counterpartyId: Number(payer),
        date,
        amount: received!,
      })
      if (!lines)
        throw new Error(
          `入金された${yen(received!)}が、売掛金の残り${yen(left)}より多くなっています`,
        )
      if (onCollect) return onCollect(lines)
      const { id } = await api.createEntry({
        entryDate: date,
        description: description.trim() || null,
        status: 'confirmed',
        lines: [{ side: 'debit', ...parseAccountKey(into!), amount: received! }, ...lines],
      })
      const rest = left - lines.reduce((sum, l) => sum + (l.side === 'credit' ? l.amount : 0), 0)
      toast(
        `売掛金の入金 ${yen(received!)}を記帳しました（売掛金の残り ${yen(rest)}）`,
        undoEntries([id]),
      )
    })
    setBusy(false)
    if (ok) onClose()
  }

  const save = async () => {
    if (busy || problems.stop() || !gross || withholding === null || fee === null) return
    setBusy(true)
    const input: WithholdingSaleInput = {
      entryDate: date,
      saleDate: soldOn,
      counterpartyId: Number(payer),
      gross,
      withholding,
      fee,
      description: description.trim() || null,
    }
    const ok = await attempt(async () => {
      if (onSave) return onSave(input)
      const { accountId, subAccountId } = parseAccountKey(into!)
      const { entryId, saleEntryId } = await api.postWithholdingSale({
        ...input,
        depositAccountId: accountId,
        depositSubAccountId: subAccountId,
      })
      toast(
        `売上 ${yen(gross)}と源泉徴収 ${yen(withholding)}を記帳しました`,
        undoEntries(saleEntryId === null ? [entryId] : [entryId, saleEntryId]),
      )
    })
    setBusy(false)
    if (ok) onClose()
  }

  const named = (lines: readonly WithheldSaleLine[]) =>
    lines.map((l) => ({
      side: l.side,
      amount: l.amount,
      ...ACCOUNT_OF[l.role],
      ...(l.role === 'deposit' && { accountName: place }),
    }))

  return (
    <Dialog
      title={deposit ? '源泉徴収された売上として入れる' : '源泉徴収された売上を入れる'}
      onClose={onClose}
      foot={
        <>
          <button type="button" className="btn" onClick={onClose}>
            キャンセル
          </button>
          <button type="submit" form="withheld-sale" className="btn btn-primary" disabled={busy}>
            {deposit ? '確定' : '仕訳を入れる'}
          </button>
        </>
      }
    >
      <form
        ref={problems.form}
        id="withheld-sale"
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        {deposit && own && (
          <p className="picked-row">
            <span className="sub">{monthDay(deposit.entryDate)}</span>
            <span className="grow ellipsis" title={deposit.description ?? undefined}>
              {deposit.description}
            </span>
            <b className="num">{yen(own.amount)}</b>
          </p>
        )}
        <div className="grid-2">
          <Field label="取引先" error={problems.of('payer')} style={{ gridColumn: '1 / -1' }}>
            <Combo
              data-autofocus={known.payer === null || undefined}
              value={payer}
              options={counterparties}
              onChange={setPayer}
              create={{ label: '取引先に追加', onSelect: setAdding }}
            />
          </Field>
          {payer && date && (
            <Unpaid
              payer={Number(payer)}
              date={date}
              amount={received}
              fixed={!!deposit}
              onCollect={onCollect || !deposit ? collect : undefined}
            />
          )}
          <Field label="売上の額（税込）" error={problems.of('gross')}>
            <span className="with-suffix">
              <MoneyInput
                data-autofocus={known.payer !== null || undefined}
                value={gross}
                onChange={setGross}
              />
              円
            </span>
          </Field>
          {!deposit && (
            <Field label="入金された額" error={problems.of('received')}>
              <span className="with-suffix">
                <MoneyInput value={received} onChange={setReceived} />円
              </span>
            </Field>
          )}
          <Field
            label="源泉徴収税額"
            error={problems.of('withholding')}
            hint={
              gap !== null && gap > 0 && !found && typed === null
                ? `差の${yenText(gap)}円は、ふつうの計算（10.21%）と合いません。支払明細の額を入れてください`
                : undefined
            }
          >
            <span className="with-suffix">
              <MoneyInput value={withholding} onChange={setTyped} />円
            </span>
          </Field>
          {!deposit && (
            <Field label="入金日" error={problems.of('date')}>
              <DateInput value={date} base={year.startDate} onChange={setDate} />
            </Field>
          )}
          <Field
            label="仕事を終えた日"
            error={problems.of('soldOn')}
            hint="売上は、この日の年の収入になります"
          >
            <DateInput value={soldOn} base={date} onChange={setFinished} />
          </Field>
          {!deposit && (
            <Field
              label="入金された口座"
              error={problems.of('into')}
              style={{ gridColumn: '1 / -1' }}
            >
              <Combo value={into} options={banks} onChange={setBank} />
            </Field>
          )}
          <Field label="摘要" style={{ gridColumn: '1 / -1' }}>
            <input
              value={description}
              placeholder="例 10月分 原稿料"
              onChange={(e) => setDescription(e.target.value)}
            />
          </Field>
        </div>
        {planned ? (
          <div aria-live="polite">
            <h3>入る仕訳</h3>
            {planned.sale && (
              <PlannedSlip description={`${monthDay(soldOn)}　売上`} lines={named(planned.sale)} />
            )}
            <PlannedSlip
              description={`${monthDay(date)}　${planned.sale ? '入金' : '売上と入金'}`}
              lines={named(planned.deposit)}
            />
          </div>
        ) : (
          !deposit && (
            <p className="note">
              銀行の明細から取り込む入金は、「取込と確認」で入れます。ここで入れると二重になります。
            </p>
          )
        )}
      </form>
      {adding !== null && (
        <CounterpartyDialog
          name={adding}
          onSaved={(id) => setPayer(String(id))}
          onClose={() => setAdding(null)}
        />
      )}
    </Dialog>
  )
}

/** 売上先の売掛金が残っているときの知らせ。もう入れた売上なら、ここで入れると二重になる。 */
function Unpaid({
  payer,
  date,
  amount,
  fixed,
  onCollect,
}: {
  payer: number
  date: string
  amount: number | null
  fixed: boolean
  onCollect?: () => Promise<void>
}) {
  const params = usePaused({ counterpartyId: payer, date, amount })
  const { data } = useQuery('receivableCollection', params, () => api.receivableCollection(params))
  if (!data || data.left === 0 || params.counterpartyId !== payer) return null
  const { left, lines } = data
  // 額をこれから打つときは、ボタンを先に出しておく（打っている欄を動かさない）。
  const offer = onCollect && (lines || !fixed)
  return (
    <div style={{ gridColumn: '1 / -1' }}>
      <Callout
        kind="warn"
        actions={
          offer && (
            <button type="button" className="btn btn-sm" onClick={() => void onCollect()}>
              売掛金の入金として確定
            </button>
          )
        }
      >
        この取引先の売掛金が{yen(left)}
        残っています。もう入れた売上の入金なら、ここで売上を入れると二重になります。
      </Callout>
    </div>
  )
}

const ACCOUNT_OF: Record<
  WithheldSaleLine['role'],
  { accountName: string; subAccountName?: string }
> = {
  deposit: { accountName: '普通預金' },
  receivable: { accountName: '売掛金' },
  withheld: { accountName: '事業主貸', subAccountName: '源泉所得税' },
  fee: { accountName: '支払手数料' },
  sale: { accountName: '売上高' },
}
