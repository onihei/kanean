import { useMemo, useRef, useState } from 'react'
import { foodTaxRate, PARTNER_ACCOUNTS } from '@kanean/shared'
import { api, type Account, type EntryView, type Side } from '../api.js'
import { copyOf, draftInput, emptyDraft, type EntryDraft, type SideDraft } from '../lib/entry.js'
import { yenText } from '../lib/format.js'
import {
  accountOptions,
  defaultTaxCategory,
  isPaidFor,
  parseAccountKey,
  taxCategoryOn,
  useCounterpartyOptions,
  useMasters,
} from '../lib/masters.js'
import { useKept } from '../lib/query.js'
import { SUSPENSE } from '../lib/review.js'
import { useStored } from '../lib/stored.js'
import { useWorkspace } from '../lib/workspace.js'
import { Combo, DateInput, isPlainEnter, MoneyInput, type ComboOption } from '../ui/inputs.js'
import { Field, Seg } from '../ui/layout.js'
import { attempt, toast } from '../ui/overlay.js'
import { useProblems } from '../ui/problems.js'
import { submitNow } from '../ui/submit.js'
import { ChosenEvidence, EvidenceDrop } from './Attachments.js'
import { attachFiles, DescriptionInput, focusNext, savedText } from './EntryForm.js'
import { TaxCategorySelect } from './TaxCategorySelect.js'
import { undoEntries } from './undo.js'
import { useDateProblem } from './yearOfDate.js'

type Kind = 'expense' | 'income' | 'transfer'

// 候補の絞り込み（標準の勘定科目表の「分類」で見る）。
const EXPENSE = new Set(['経費', '当期仕入高', '繰入額等'])
const isMoney = (a: Account): boolean => a.category === '現金及び預金'
const isPaidFrom = (a: Account): boolean =>
  isMoney(a) || a.name === '事業主借' || a.category === '仕入債務' || a.name === '未払金'
const isReceivedIn = (a: Account): boolean =>
  isMoney(a) || a.name === '事業主貸' || a.category === '売上債権'
const isPocket = (a: Account): boolean =>
  isMoney(a) || a.name === '未払金' || a.name === '事業主貸' || a.name === '事業主借'

interface KindDef {
  label: string
  target: string
  fund: string
  flow?: 'in' | 'out'
  isTarget: (a: Account) => boolean
  isFund: (a: Account) => boolean
}
const KINDS: Record<Kind, KindDef> = {
  expense: {
    label: '支出',
    target: '科目',
    fund: '支払元',
    flow: 'out',
    isTarget: (a) => EXPENSE.has(a.category) && isPaidFor(a),
    isFund: isPaidFrom,
  },
  income: {
    label: '収入',
    target: '科目',
    fund: '入金先',
    flow: 'in',
    isTarget: (a) => a.category === '売上（収入）金額',
    isFund: isReceivedIn,
  },
  transfer: {
    label: '口座間の振替',
    target: '振替先',
    fund: '振替元',
    isTarget: isPocket,
    isFund: isPocket,
  },
}
/** ふだんは出さず、打って探したときにだけ出す科目（生活費・借入金の返済・敷金・預り金など）。 */
const isOther =
  (def: KindDef) =>
  (a: Account): boolean =>
    !def.isTarget(a) &&
    isPaidFor(a) &&
    a.name !== SUSPENSE &&
    (def.flow ? !isMoney(a) : a.reportType === 'BS')

interface EasyDraft {
  entryDate: string
  amount: number | null
  target: string | null
  taxCategoryId: number | null
  counterpartyId: number | null
  description: string
}
const blank = (entryDate: string): EasyDraft => ({
  entryDate,
  amount: null,
  target: null,
  taxCategoryId: null,
  counterpartyId: null,
  description: '',
})
const isBlank = ({ amount, target, counterpartyId, description }: EasyDraft): boolean =>
  amount === null && target === null && counterpartyId === null && description === ''

/**
 * かんたん入力。支出・収入・振替を選び、日付・金額・科目・口座だけで1件の仕訳にする。
 * 書きかけは、ほかの画面を見ても、アプリを終えても残る。
 * 呼び出した過去の仕訳が複合仕訳なら、onComplex で振替伝票へ引き継ぐ（引き継いだら true）。
 */
export function EasyEntryForm({
  date,
  onComplex,
}: {
  date: string
  onComplex: (draft: EntryDraft, files: File[], typed: number | null) => Promise<boolean>
}) {
  const { book, year } = useWorkspace()
  const masters = useMasters()
  const counterparties = useCounterpartyOptions()
  const [kind, setKind] = useStored<Kind>(`kanean.entry.kind.${book.id}`, 'expense')
  /** 種類ごとに、前に使った口座。 */
  const [lastFunds, setLastFunds] = useStored<Partial<Record<Kind, string | null>>>(
    `kanean.entry.funds.${book.id}`,
    {},
  )
  const [kept, keep] = useStored<EasyDraft | null>(
    `kanean.entry.easy.${book.id}.${year.year}`,
    null,
  )
  const [draft, setDraft] = useState(() => kept ?? blank(date))
  /** 描き直しを待たずに読む、いまの内容。1回の操作で続けて変わっても、前の変更を消さない。 */
  const latest = useRef(draft)
  const { entryDate, amount, target, taxCategoryId, description } = draft
  /** 振替に相手は無い。種類を切り替えて戻したときのために、選んだ相手は書きかけに残しておく。 */
  const counterpartyId = kind === 'transfer' ? null : draft.counterpartyId
  const [files, setFiles] = useKept<File[]>(`entry/easy-files/${year.year}`, [])
  const [busy, setBusy] = useState(false)
  const def = KINDS[kind]
  const targets = useMemo(() => accountOptions(masters, def.isTarget, def.flow), [masters, def])
  const others = useMemo(() => accountOptions(masters, isOther(def), def.flow), [masters, def])
  const funds = useMemo(() => accountOptions(masters, def.isFund), [masters, def])
  const fund = funds.find((o) => o.key === lastFunds[kind] && !o.retired)?.key ?? null
  const setFund = (key: string | null) => setLastFunds({ ...lastFunds, [kind]: key })

  const patch = (p: Partial<EasyDraft>) => {
    const next = { ...latest.current, ...p }
    latest.current = next
    setDraft(next)
    keep(isBlank(next) ? null : next)
  }
  const chooseTarget = (key: string | null) =>
    patch({
      target: key,
      taxCategoryId: key
        ? defaultTaxCategory(masters, parseAccountKey(key), latest.current.entryDate)
        : null,
    })
  const chooseDate = (date: string) => {
    // 飲食料品の税率が変わる日をまたいだら、税区分もその日のものに替える。
    const { target, taxCategoryId, entryDate } = latest.current
    const crossed = target !== null && foodTaxRate(date) !== foodTaxRate(entryDate)
    patch({
      entryDate: date,
      ...(crossed && {
        taxCategoryId: taxCategoryOn(
          masters,
          taxCategoryId,
          parseAccountKey(target).accountId,
          date,
        ),
      }),
    })
  }
  const switchKind = (k: Kind) => {
    setKind(k)
    chooseTarget(null)
    problems.clear()
  }

  // 支出は借方が科目・貸方が口座、収入はその逆。振替は借方が移した先。
  const targetSide: Side = kind === 'income' ? 'credit' : 'debit'
  const fundSide: Side = kind === 'income' ? 'debit' : 'credit'
  const side = (account: string | null, p: Partial<SideDraft> = {}): SideDraft => ({
    account,
    amount,
    taxCategoryId: null,
    taxAmount: null,
    counterpartyId: null,
    departmentId: null,
    description: null,
    lineNo: null,
    ...p,
  })
  const dateProblem = useDateProblem(entryDate)
  const problems = useProblems({
    date: !entryDate
      ? '日付を入れてください'
      : dateProblem !== null && '仕訳を入れられない日付です',
    amount: !amount && '金額を入れてください',
    target: !target && `${def.target}を選んでください`,
    fund: !fund ? `${def.fund}を選んでください` : target === fund && '振替先と振替元が同じです',
    description:
      kind !== 'transfer' &&
      !description.trim() &&
      counterpartyId === null &&
      '何の取引か分かるように、摘要か取引先を入れてください',
  })

  const recall = async (e: EntryView) => {
    const copy = copyOf(e, entryDate, masters)
    const { rows } = copy
    const t = rows[0][targetSide]
    const f = rows[0][fundSide]
    const usable = (options: readonly ComboOption[], account: string | null) =>
      options.some((o) => o.key === account && !o.retired)
    if (
      rows.length > 1 ||
      !usable([...targets, ...others], t.account) ||
      !usable(funds, f.account)
    ) {
      if (!(await onComplex(copy, files, latest.current.amount))) return
      patch(blank(entryDate))
      setFiles([])
      return
    }
    // もう入れてある金額・科目・取引先は変えない（毎月額の違う支払いで、前回の額に戻さないように）。
    const now = latest.current
    patch({
      description: copy.description,
      amount: now.amount ?? t.amount,
      counterpartyId: now.counterpartyId ?? t.counterpartyId,
      ...(now.target === null && { target: t.account, taxCategoryId: t.taxCategoryId }),
    })
    if (now.target === null) setFund(f.account)
  }

  const save = async (status: 'draft' | 'confirmed') => {
    // 確認待ちにする分は、あとで書き足せるように、摘要が無くても受ける。
    // 読み取れない文字が残っている欄があれば、打つ前の値で入れずに、その欄へ移る。
    if (
      busy ||
      !problems.form.current?.checkValidity() ||
      problems.stop(status === 'draft' ? ['description'] : [])
    )
      return
    setBusy(true)
    // 登録を待たずに空けて、続けて打てるようにする（日付と口座は残す）。登録できなければ元に戻す。
    const sent = latest.current
    const refill = () => {
      patch(sent)
      setFiles(files)
    }
    patch(blank(entryDate))
    setFiles([])
    problems.form.current?.querySelector('input')?.focus()
    const ok = await attempt(async () => {
      const { id } = await api.createEntry({
        ...draftInput({
          ...emptyDraft(entryDate),
          description,
          rows: [
            {
              key: 0,
              [targetSide]: side(target, { taxCategoryId, counterpartyId }),
              [fundSide]: side(fund, byPartner ? { counterpartyId } : {}),
            } as unknown as EntryDraft['rows'][number],
          ],
        }),
        status,
      })
      await attachFiles(id, files)
      const what =
        kind === 'transfer'
          ? `${pocketOf(fund)} から ${pocketOf(target)} へ `
          : `${nameOf(target)} `
      toast(savedText(`${what}${yenText(amount!)}円`, status, entryDate, year.year), {
        key: 'entry',
        ...undoEntries([id], () => {
          if (!isBlank(latest.current)) return
          setKind(kind)
          setFund(fund)
          refill()
        }),
      })
    })
    setBusy(false)
    if (!ok) refill()
  }

  const targetInput = useRef<HTMLInputElement>(null)
  const fundInput = useRef<HTMLInputElement>(null)
  const partnerInput = useRef<HTMLInputElement>(null)
  const nextFrom = (ref: typeof targetInput) => () => ref.current && focusNext(ref.current)
  const nameOf = (key: string | null) =>
    [...targets, ...others, ...funds].find((o) => o.key === key)?.label ?? '…'
  /** 口座の名前。補助科目（銀行名）があれば、それだけで分かる。 */
  const pocketOf = (key: string | null) => nameOf(key).split(' ／ ').at(-1)
  // 掛けの相手は、口座の側（売掛金・買掛金）でも分かるようにする。カードなど補助科目を選んだときは、相手は店なので付けない。
  const byPartner =
    fund !== null && counterpartyId !== null && PARTNER_ACCOUNTS.includes(nameOf(fund))

  return (
    <form
      ref={problems.form}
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
        if (!isPlainEnter(e) || e.defaultPrevented || el.tagName === 'BUTTON') return
        e.preventDefault()
        focusNext(el)
      }}
    >
      <Seg
        label="種類"
        value={kind}
        onChange={switchKind}
        options={(Object.keys(KINDS) as Kind[]).map((k) => ({ value: k, label: KINDS[k].label }))}
      />
      <div className="easy-grid">
        <Field label="日付" error={dateProblem ?? problems.of('date')}>
          <DateInput autoFocus value={entryDate} base={year.startDate} onChange={chooseDate} />
        </Field>
        <Field label="金額（税込）" error={problems.of('amount')}>
          <MoneyInput
            className="amount-l"
            placeholder="0"
            value={amount}
            onChange={(amount) => patch({ amount })}
          />
        </Field>
        <Field label={def.target} error={problems.of('target')}>
          <Combo
            ref={targetInput}
            placeholder={kind === 'transfer' ? '口座を選ぶ' : '名前・読み・ローマ字で探せます'}
            value={target}
            options={targets}
            more={others}
            onChange={chooseTarget}
            onEnter={nextFrom(targetInput)}
          />
        </Field>
        <Field label={def.fund} error={problems.of('fund')}>
          <Combo
            ref={fundInput}
            placeholder="口座を選ぶ"
            value={fund}
            options={funds}
            onChange={setFund}
            onEnter={nextFrom(fundInput)}
          />
        </Field>
        <Field label="摘要" error={problems.of('description')} style={{ gridColumn: 'span 2' }}>
          <DescriptionInput
            value={description}
            onChange={(description) => patch({ description })}
            onRecall={(e) => void recall(e)}
          />
        </Field>
        {kind !== 'transfer' && (
          <Field label="取引先">
            <Combo
              ref={partnerInput}
              placeholder="なし"
              value={counterpartyId == null ? null : String(counterpartyId)}
              options={counterparties}
              onChange={(id) => patch({ counterpartyId: id ? Number(id) : null })}
              onEnter={nextFrom(partnerInput)}
            />
          </Field>
        )}
        {kind !== 'transfer' && (
          <Field label="税区分">
            <TaxCategorySelect
              date={entryDate}
              account={target ? parseAccountKey(target) : null}
              value={taxCategoryId}
              disabled={!target}
              emptyLabel={target ? undefined : '科目を選ぶと決まります'}
              onChange={(taxCategoryId) => patch({ taxCategoryId })}
            />
          </Field>
        )}
      </div>
      <ChosenEvidence files={files} onChange={setFiles} />
      <div className="entry-foot">
        <EvidenceDrop
          label={files.length > 0 ? 'ほかにも添付' : '領収書・請求書を添付'}
          onFiles={(f) => setFiles([...files, ...f])}
        />
        <span className="grow small" role="status">
          {target && fund && amount && (
            <span className="muted">
              {nameOf(kind === 'income' ? fund : target)} /{' '}
              {nameOf(kind === 'income' ? target : fund)}
              {'　'}
              {yenText(amount)}
            </span>
          )}
        </span>
        <button type="button" className="btn" disabled={busy} onClick={() => save('draft')}>
          確認待ちに入れる
        </button>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          登録
          <span className="key-hint">⌘↵</span>
        </button>
      </div>
    </form>
  )
}
