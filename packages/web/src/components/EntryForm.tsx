import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { api, type EntryView, type Side } from '../api.js'
import {
  copyOf,
  draftInput,
  draftProblem,
  draftTotals,
  emptyDraft,
  emptyRow,
  isBlankDraft,
  onDate,
  recallCounter,
  type EntryDraft,
  type RowDraft,
  type SideDraft,
} from '../lib/entry.js'
import { yenText } from '../lib/format.js'
import {
  defaultTaxCategory,
  parseAccountKey,
  useAccountOptions,
  useCounterpartyOptions,
  useMasters,
} from '../lib/masters.js'
import { useKept } from '../lib/query.js'
import { SUSPENSE } from '../lib/review.js'
import { useWorkspace } from '../lib/workspace.js'
import { Icon } from '../ui/Icon.js'
import {
  Combo,
  DateInput,
  isPlainEnter,
  MoneyInput,
  SuggestInput,
  type ComboOption,
} from '../ui/inputs.js'
import { Field, UnreadTo } from '../ui/layout.js'
import { attempt, toast, toastError } from '../ui/overlay.js'
import { focusInvalid, submitNow } from '../ui/submit.js'
import { ChosenEvidence, EvidenceDrop } from './Attachments.js'
import { TaxCategorySelect } from './TaxCategorySelect.js'
import { undoEdits, undoEntries } from './undo.js'
import { useDateProblem } from './yearOfDate.js'

/** 振替伝票の書きかけに添えた書類。 */
export function useSlipFiles(): [File[], (files: File[]) => void] {
  const { year } = useWorkspace()
  return useKept<File[]>(`entry/slip-files/${year.year}`, [])
}

/** 登録のしかた。confirmed は帳簿に載せる、draft は確認待ちにしておく。 */
type Saving = 'draft' | 'confirmed'

/** 次の入力欄へ移る。Enter だけで伝票の最後まで進めるようにする。 */
export function focusNext(from: HTMLElement): void {
  const fields = [
    ...(from
      .closest('form')
      ?.querySelectorAll<HTMLElement>(
        'input:not(:disabled, [tabindex="-1"], [type="file"]), select:not(:disabled), button[type="submit"]',
      ) ?? []),
  ]
  fields.find((f) => from.compareDocumentPosition(f) & Node.DOCUMENT_POSITION_FOLLOWING)?.focus()
}

/** 登録したあとに、選んでおいた証憑を付ける。 */
export async function attachFiles(entryId: number, files: readonly File[]): Promise<void> {
  try {
    for (const f of files) await api.uploadAttachment(entryId, f)
  } catch (e) {
    toastError(
      new Error(
        `仕訳は登録しましたが、領収書などのファイルを保存できませんでした。仕訳帳から付け直してください。（${(e as Error).message}）`,
      ),
    )
  }
}

/** 登録の知らせ。表示中とは別の年度に入ったときは、どの年度かも言う。 */
export function savedText(
  what: string,
  how: 'draft' | 'confirmed',
  entryDate: string,
  shownYear: number,
): string {
  const year = Number(entryDate.slice(0, 4))
  return `${what}を${year === shownYear ? '' : `${year}年度に`}${how === 'draft' ? '確認待ちに入れ' : '登録し'}ました`
}

/**
 * 振替伝票。借方と貸方を1行に並べ、複合仕訳は行を足して入れる。
 * entryId があれば登録済みの仕訳を直し、無ければ新しく登録する。
 */
export function EntryForm({
  initial,
  entryId,
  wasDraft = false,
  imported = false,
  onEdit,
  onSaved,
  onCancel,
}: {
  initial: EntryDraft
  entryId?: number
  /** 下書きを直しているとき。確定するかどうかを保存のときに選べる。 */
  wasDraft?: boolean
  /** 明細から作った仕訳。過去の仕訳を写しても、口座の行と摘要は明細のまま残す。 */
  imported?: boolean
  /** 書きかけの内容。空になったら null。 */
  onEdit?: (draft: EntryDraft | null) => void
  onSaved: () => void
  onCancel?: () => void
}) {
  const { year } = useWorkspace()
  const masters = useMasters()
  const accountOptions = useAccountOptions()
  const [draft, setDraft] = useState(initial)
  /** 描き直しを待たずに読む、いまの内容。科目を決めてすぐ金額へ移ったときも、決めた科目を見て動く。 */
  const latest = useRef(draft)
  const change = (f: (d: EntryDraft) => EntryDraft) => {
    latest.current = f(latest.current)
    setDraft(latest.current)
  }
  // 仕訳入力の画面では、添えた書類も書きかけと一緒に残す。窓で開いたとき（直す・複写する）は、閉じれば捨てる。
  const kept = useSlipFiles()
  const own = useState<File[]>([])
  const [files, setFiles] = onEdit ? kept : own
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  /** 送ろうとした登録のしかた。足りない欄に印を付ける。 */
  const [tried, setTried] = useState<Saving | null>(null)
  /** 表の中の欄の、読み取れない理由（欄の名前 → 理由）。 */
  const [unread, setUnread] = useState<ReadonlyMap<string, string>>(new Map())
  const onUnread = useCallback(
    (at: string, problem: string | null) =>
      setUnread((known) => {
        if ((known.get(at) ?? null) === problem) return known
        const next = new Map(known)
        if (problem === null) next.delete(at)
        else next.set(at, problem)
        return next
      }),
    [],
  )
  const [detail, setDetail] = useState(() =>
    initial.rows.some((r) =>
      [r.debit, r.credit].some((s) => s.counterpartyId ?? s.departmentId ?? s.description),
    ),
  )
  const form = useRef<HTMLFormElement>(null)

  useEffect(() => onEdit?.(isBlankDraft(draft) ? null : draft), [draft, onEdit])

  const editing = entryId != null
  const totals = draftTotals(draft)
  // 10桁の額は、ふだんの幅では最後の数字が隠れる。
  const moneyWidth = Math.max(totals.debit, totals.credit) >= 1_000_000_000 ? 132 : 116
  const isSuspense = (s: SideDraft): boolean =>
    s.account !== null &&
    masters.accounts.some(
      (a) => a.name === SUSPENSE && a.id === parseAccountKey(s.account!).accountId,
    )
  // 確認待ちにする分は、あとで書き足せるように、摘要が無くても受ける。
  const unexplained = (how: Saving | null): boolean =>
    how === 'confirmed' &&
    !editing &&
    !draft.description.trim() &&
    !draft.rows.some(({ debit, credit }) =>
      [debit, credit].some((s) => s.counterpartyId != null || s.description),
    )
  const dateProblem = useDateProblem(draft.entryDate)
  const problemOf = (how: Saving): string | null =>
    draftProblem(draft) ??
    (dateProblem !== null ? '仕訳を入れられない日付です' : null) ??
    // 仮の科目のまま確定すると、確認の一覧から消えて忘れられる。
    (wasDraft &&
    how === 'confirmed' &&
    draft.rows.some((r) => isSuspense(r.debit) || isSuspense(r.credit))
      ? `科目が決まっていない行があります（${SUSPENSE}）`
      : null)
  const patch = (p: Partial<EntryDraft>) => change((d) => ({ ...d, ...p }))
  const setSide = (key: number, side: Side, p: Partial<SideDraft>) =>
    change((d) => ({
      ...d,
      rows: d.rows.map((r) => (r.key === key ? { ...r, [side]: { ...r[side], ...p } } : r)),
    }))

  const chooseAccount = (key: number, side: Side, account: string | null) =>
    setSide(key, side, {
      account,
      taxAmount: null,
      taxCategoryId: account
        ? defaultTaxCategory(masters, parseAccountKey(account), latest.current.entryDate)
        : null,
    })

  /** 空の金額欄に入ったら、貸借が合う金額を入れておく（違えばそのまま打ち直せる）。 */
  const fillRest = (key: number, side: Side, input: HTMLInputElement) => {
    const now = draftTotals(latest.current)
    const rest = now[side === 'debit' ? 'credit' : 'debit'] - now[side]
    const value = latest.current.rows.find((r) => r.key === key)?.[side]
    // 打ちかけの、読み取れない文字があれば触らない。
    if (!value?.account || value.amount != null || input.value !== '' || rest <= 0) return
    setSide(key, side, { amount: rest })
    requestAnimationFrame(() => input.select())
  }

  const addRow = () => {
    change((d) => ({ ...d, rows: [...d.rows, emptyRow()] }))
    requestAnimationFrame(() =>
      form.current?.querySelector<HTMLElement>('tbody:last-of-type input')?.focus(),
    )
  }
  const removeRow = (key: number) =>
    change((d) => ({
      ...d,
      rows: d.rows.length > 1 ? d.rows.filter((r) => r.key !== key) : [emptyRow()],
    }))

  /** 金額のあとの Enter。貸借が合っていれば登録へ、まだなら次の行へ進む。 */
  const afterLastAmount = (from: HTMLElement, row: RowDraft) => {
    const last = draft.rows[draft.rows.length - 1].key === row.key
    if (last && totals.debit !== totals.credit) addRow()
    else if (last) form.current?.querySelector<HTMLElement>('button[type="submit"]')?.focus()
    else focusNext(from)
  }

  const save = async (how: Saving) => {
    setTried(how)
    // 読み取れない文字が残っている欄があれば、打つ前の値で入れずに、その欄へ移る。
    if (busy || !form.current?.checkValidity()) return
    if (problemOf(how) || unexplained(how)) return focusInvalid(form.current)
    setBusy(true)
    const input = draftInput(draft)
    const debits = [
      ...new Set(
        draft.rows.flatMap((r) =>
          r.debit.account ? [accountOptions.find((o) => o.key === r.debit.account)?.label] : [],
        ),
      ),
    ]
    const what = `${debits[0]}${debits.length > 1 ? 'ほか' : ''} ${yenText(totals.debit)}円`
    if (entryId != null) {
      const confirming = wasDraft && how === 'confirmed'
      const ok = await attempt(async () => {
        const { logId } = await api.updateEntry(entryId, { ...input, note: note.trim() || null })
        if (confirming) await api.confirm(entryId)
        toast(
          `${what}の仕訳を${confirming ? '確定' : '直'}しました`,
          confirming
            ? {
                label: '確認待ちに戻す',
                onSelect: () =>
                  void attempt(() => api.unconfirmEntry(entryId), '確認待ちに戻しました'),
              }
            : undoEdits([logId]),
        )
      })
      setBusy(false)
      if (ok) onSaved()
      return
    }
    // 登録を待たずに空けて、続けて打てるようにする（日付は残す）。登録できなければ元に戻す。
    const refill = () => {
      change(() => draft)
      setFiles(files)
    }
    change(() => emptyDraft(draft.entryDate))
    setFiles([])
    setTried(null)
    requestAnimationFrame(() => form.current?.querySelector('input')?.focus())
    const ok = await attempt(async () => {
      const { id } = await api.createEntry({
        ...input,
        status: how === 'draft' ? 'draft' : 'confirmed',
      })
      await attachFiles(id, files)
      toast(savedText(what, how, draft.entryDate, year.year), {
        key: 'entry',
        ...undoEntries([id], () => isBlankDraft(latest.current) && refill()),
      })
    })
    setBusy(false)
    if (ok) return onSaved()
    refill()
  }

  return (
    <form
      ref={form}
      className="entry-form"
      onSubmit={(e) => {
        e.preventDefault()
        void save('confirmed')
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault()
          if (!e.repeat) submitNow(e.currentTarget)
          return
        }
        const el = e.target as HTMLElement
        if (
          !isPlainEnter(e) ||
          e.defaultPrevented ||
          el.tagName === 'BUTTON' ||
          el.tagName === 'TEXTAREA'
        )
          return
        e.preventDefault()
        focusNext(el)
      }}
    >
      <div className="entry-head">
        <Field
          label="日付"
          error={dateProblem ?? (tried && !draft.entryDate && '日付を入れてください')}
        >
          <DateInput
            autoFocus={!editing}
            data-autofocus
            value={draft.entryDate}
            base={year.startDate}
            onChange={(entryDate) => change((d) => onDate(d, entryDate, masters))}
          />
        </Field>
        <Field
          label="摘要"
          error={unexplained(tried) && '何の取引か分かるように、摘要か取引先を入れてください'}
          style={{ flex: 1 }}
        >
          <DescriptionInput
            value={draft.description}
            onChange={(description) => patch({ description })}
            onRecall={(e) =>
              change((d) => {
                if (imported)
                  return { ...recallCounter(d, e, masters), description: initial.description }
                const { description, rows } = copyOf(e, d.entryDate, masters)
                // もう科目か金額を入れてあれば、摘要だけを写す。
                const typed = d.rows.some((r) =>
                  [r.debit, r.credit].some((s) => s.account !== null || s.amount !== null),
                )
                return { ...d, description, ...(!typed && { rows }) }
              })
            }
          />
        </Field>
        <Field label="伝票番号" style={{ width: 110 }}>
          <input value={draft.slipNo} onChange={(e) => patch({ slipNo: e.target.value })} />
        </Field>
      </div>

      <table className="entry-grid">
        <colgroup>
          <col />
          <col style={{ width: 128 }} />
          <col style={{ width: moneyWidth }} />
          <col />
          <col style={{ width: 128 }} />
          <col style={{ width: moneyWidth }} />
          <col style={{ width: 34 }} />
        </colgroup>
        <thead>
          <tr>
            <th>借方科目</th>
            <th>税区分</th>
            <th className="num">金額</th>
            <th>貸方科目</th>
            <th>税区分</th>
            <th className="num">金額</th>
            <th />
          </tr>
        </thead>
        {draft.rows.map((row, i) => (
          <tbody key={row.key}>
            <tr>
              {(['debit', 'credit'] as const).map((side) => (
                <SideCells
                  key={side}
                  side={side}
                  row={row}
                  index={i}
                  date={draft.entryDate}
                  options={accountOptions}
                  invalid={tried !== null}
                  blank={isBlankDraft(draft) && i === 0}
                  onUnread={onUnread}
                  onAccount={(account) => chooseAccount(row.key, side, account)}
                  onChange={(p) => setSide(row.key, side, p)}
                  onAmountFocus={(input) => fillRest(row.key, side, input)}
                  onAmountEnter={(input) =>
                    side === 'debit' ? focusNext(input) : afterLastAmount(input, row)
                  }
                />
              ))}
              <td>
                <button
                  type="button"
                  tabIndex={-1}
                  className="btn btn-icon btn-sm btn-ghost"
                  aria-label={`${i + 1}行目を消す`}
                  onClick={() => removeRow(row.key)}
                >
                  <Icon name="x" size={14} />
                </button>
              </td>
            </tr>
            {detail && (
              <tr className="detail">
                {(['debit', 'credit'] as const).map((side) => (
                  <SideDetail
                    key={side}
                    value={row[side]}
                    label={`${i + 1}行目の${side === 'debit' ? '借方' : '貸方'}`}
                    onUnread={onUnread}
                    onChange={(p) => setSide(row.key, side, p)}
                  />
                ))}
                <td />
              </tr>
            )}
          </tbody>
        ))}
        <tfoot>
          <tr>
            <td colSpan={2}>
              <span className="row">
                <button type="button" className="btn btn-sm" onClick={addRow}>
                  <Icon name="plus" size={13} />
                  行を追加
                </button>
                <label className="check small">
                  <input
                    type="checkbox"
                    checked={detail}
                    onChange={(e) => setDetail(e.target.checked)}
                  />
                  取引先・部門・行の摘要
                </label>
              </span>
            </td>
            <td className="num strong">{yenText(totals.debit)}</td>
            <td
              colSpan={2}
              className={totals.debit === totals.credit ? 'muted small' : 'small warn-text'}
            >
              {totals.debit !== totals.credit &&
                `差額 ${yenText(Math.abs(totals.debit - totals.credit))}円`}
            </td>
            <td className="num strong">{yenText(totals.credit)}</td>
            <td />
          </tr>
        </tfoot>
      </table>
      <p className="entry-problem error-text small" role="alert">
        {unread.size > 0
          ? [...unread].map(([at, problem]) => `${at}: ${problem}`)[0]
          : tried && problemOf(tried)}
      </p>

      <div className="entry-extra">
        <Field label="メモ" style={{ flex: 1 }}>
          <input
            value={draft.memo}
            placeholder="帳簿には載せない覚え書き"
            onChange={(e) => patch({ memo: e.target.value })}
          />
        </Field>
        {editing ? (
          <Field label="直した理由（変更の履歴に残ります）" style={{ flex: 1 }}>
            <input value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
        ) : (
          <div className="field" style={{ flex: 1 }}>
            領収書など
            <EvidenceDrop
              label={files.length > 0 ? 'ほかにも添付' : '領収書・請求書を添付'}
              onFiles={(f) => setFiles([...files, ...f])}
            />
            <ChosenEvidence files={files} onChange={setFiles} />
          </div>
        )}
      </div>

      <div className="entry-foot">
        <span className="grow" />
        {onCancel && (
          <button type="button" className="btn" onClick={onCancel}>
            キャンセル
          </button>
        )}
        {!editing && (
          <button type="button" className="btn" disabled={busy} onClick={() => save('draft')}>
            確認待ちに入れる
          </button>
        )}
        {wasDraft && (
          <button type="button" className="btn" disabled={busy} onClick={() => save('draft')}>
            確認待ちのまま保存
          </button>
        )}
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {!editing ? '登録' : wasDraft ? '確定' : '保存'}
          <span className="key-hint">⌘↵</span>
        </button>
      </div>
    </form>
  )
}

type OnUnread = (at: string, problem: string | null) => void

/** 表の中の欄。読み取れない理由を、欄の名前（at）と一緒に伝える。 */
function Unreadable({
  at,
  onUnread,
  children,
}: {
  at: string
  onUnread: OnUnread
  children: ReactNode
}) {
  const report = useCallback((problem: string | null) => onUnread(at, problem), [at, onUnread])
  return <UnreadTo report={report}>{children}</UnreadTo>
}

function SideCells({
  side,
  row,
  index,
  date,
  options,
  invalid,
  blank,
  onUnread,
  onAccount,
  onChange,
  onAmountFocus,
  onAmountEnter,
}: {
  side: Side
  row: RowDraft
  index: number
  date: string
  options: readonly ComboOption[]
  /** 登録を試みたあと。足りない欄を赤くする。 */
  invalid: boolean
  /** 伝票がまだ空のときの、最初に入れる行。 */
  blank: boolean
  onUnread: OnUnread
  onAccount: (account: string | null) => void
  onChange: (p: Partial<SideDraft>) => void
  onAmountFocus: (input: HTMLInputElement) => void
  onAmountEnter: (input: HTMLInputElement) => void
}) {
  const value = row[side]
  const label = `${index + 1}行目の${side === 'debit' ? '借方' : '貸方'}`
  const account = useRef<HTMLInputElement>(null)
  return (
    <>
      <td>
        <Unreadable at={`${label}科目`} onUnread={onUnread}>
          <Combo
            ref={account}
            aria-label={`${label}科目`}
            aria-invalid={
              (invalid && !value.account && (value.amount != null || blank)) || undefined
            }
            placeholder="名前・読み・ローマ字"
            value={value.account}
            options={options}
            onChange={onAccount}
            onEnter={() => account.current && focusAmount(account.current)}
          />
        </Unreadable>
      </td>
      <td>
        <TaxCategorySelect
          aria-label={`${label}の税区分`}
          date={date}
          account={value.account ? parseAccountKey(value.account) : null}
          value={value.taxCategoryId}
          disabled={!value.account}
          onChange={(taxCategoryId) => onChange({ taxCategoryId, taxAmount: null })}
        />
      </td>
      <td>
        <Unreadable at={`${label}の金額`} onUnread={onUnread}>
          <MoneyInput
            aria-label={`${label}の金額`}
            aria-invalid={
              (invalid && !value.amount && (value.account != null || blank)) || undefined
            }
            value={value.amount}
            onChange={(amount) => onChange({ amount, taxAmount: null })}
            onFocus={(e) => onAmountFocus(e.currentTarget)}
            onKeyDown={(e) => {
              if (!isPlainEnter(e)) return
              e.preventDefault()
              onAmountEnter(e.currentTarget)
            }}
          />
        </Unreadable>
      </td>
    </>
  )
}

/** 科目を決めたら金額へ。税区分は科目の既定が入るので、直したいときだけ Tab で止まる。 */
const focusAmount = (account: HTMLInputElement): void =>
  account.closest('td')?.nextElementSibling?.nextElementSibling?.querySelector('input')?.focus()

function SideDetail({
  value,
  label,
  onUnread,
  onChange,
}: {
  value: SideDraft
  label: string
  onUnread: OnUnread
  onChange: (p: Partial<SideDraft>) => void
}) {
  const { departments: used, retired } = useMasters()
  const departments = [...used, ...retired.departments.filter((d) => d.id === value.departmentId)]
  const counterparties = useCounterpartyOptions()
  const partner = useRef<HTMLInputElement>(null)
  return (
    <td colSpan={3}>
      <span className="row">
        <Unreadable at={`${label}の取引先`} onUnread={onUnread}>
          <Combo
            ref={partner}
            aria-label={`${label}の取引先`}
            placeholder="取引先"
            disabled={!value.account}
            value={value.counterpartyId == null ? null : String(value.counterpartyId)}
            options={counterparties}
            onChange={(id) => onChange({ counterpartyId: id ? Number(id) : null })}
            onEnter={() => partner.current && focusNext(partner.current)}
          />
        </Unreadable>
        {departments.length > 0 && (
          <select
            aria-label={`${label}の部門`}
            disabled={!value.account}
            value={value.departmentId ?? ''}
            onChange={(e) => onChange({ departmentId: Number(e.target.value) || null })}
          >
            <option value="">部門なし</option>
            {departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        )}
        <input
          aria-label={`${label}の行の摘要`}
          placeholder="行の摘要"
          disabled={!value.account}
          value={value.description ?? ''}
          onChange={(e) => onChange({ description: e.target.value || null })}
        />
      </span>
    </td>
  )
}

/** 摘要。打つと過去の似た仕訳が並び、選ぶと科目と金額まで入る。 */
export const DescriptionInput = ({
  onRecall,
  ...rest
}: {
  value: string
  onChange: (text: string) => void
  onRecall: (entry: EntryView) => void
}) => (
  <SuggestInput
    {...rest}
    placeholder="打つと過去の仕訳が候補に出ます"
    find={api.recallEntries}
    describe={(e) => ({ key: e.id, label: e.description ?? '', hint: entrySummary(e) })}
    onChoose={onRecall}
  />
)

/** 仕訳を1行の文字にする（「通信費 / 普通預金 5,500」）。 */
export function entrySummary(e: Pick<EntryView, 'lines' | 'debitTotal'>): string {
  const names = (side: Side) =>
    [...new Set(e.lines.filter((l) => l.side === side).map((l) => l.accountName))].join('・')
  return `${names('debit')} / ${names('credit')}　${yenText(e.debitTotal)}`
}

/** 新しい仕訳の日付の初期値。見ている年度の中なら今日。終わった年度なら最後の日、まだ始まっていない年度なら最初の日。 */
export function useDefaultDate(today: string): string {
  const { startDate, endDate } = useWorkspace().year
  return today < startDate ? startDate : today > endDate ? endDate : today
}
