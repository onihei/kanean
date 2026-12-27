import { foodTaxRate } from '@kanean/shared'
import type {
  DraftView,
  EntryInput,
  EntryLineView,
  EntryView,
  ManualEntryLineInput,
  Side,
  SplitLine,
} from '../api.js'
import { yenText } from './format.js'
import { accountKey, parseAccountKey, taxCategoryOn, type Masters } from './masters.js'

/** 仕訳を、借方と貸方を1行に並べた形（振替伝票・仕訳帳の形）で扱う。 */

export interface PairedLine {
  debit?: EntryLineView
  credit?: EntryLineView
}

/** 明細を上から順に組にする。複合仕訳で数が合わない側は空く。 */
export function pairLines<L extends { side: string }>(
  lines: readonly L[],
): { debit?: L; credit?: L }[] {
  const debit = lines.filter((l) => l.side === 'debit')
  const credit = lines.filter((l) => l.side === 'credit')
  return Array.from({ length: Math.max(debit.length, credit.length) }, (_, i) => ({
    debit: debit[i],
    credit: credit[i],
  }))
}

/** 仕訳帳の行ごとの、書き足す取引先の名前。補助科目か摘要で分かる名前は書かず、同じ仕訳の中でくり返さない。 */
export function partnersByRow({
  description,
  lines,
}: Pick<EntryView, 'description' | 'lines'>): string[] {
  const told = new Set(lines.map((l) => l.subAccountName))
  return pairLines(lines).map(({ debit, credit }) => {
    const names = [debit, credit]
      .flatMap((l) => l?.counterpartyName ?? [])
      .filter((name) => !told.has(name) && !description?.includes(name))
    for (const name of names) told.add(name)
    return [...new Set(names)].join('・')
  })
}

/** 入力中の片側（借方か貸方の1明細）。 */
export interface SideDraft {
  /** 科目と補助科目（{@link accountKey}）。 */
  account: string | null
  taxCategoryId: number | null
  /** 登録済みの税額。金額・科目・税区分を変えたら null に戻し、サーバに計算し直させる。 */
  taxAmount: number | null
  amount: number | null
  counterpartyId: number | null
  departmentId: number | null
  description: string | null
  /** 登録済みの並び。取込由来の仕訳は1行目が取込元の口座という決まりがあるので、直しても崩さない。 */
  lineNo: number | null
}

export interface RowDraft {
  key: number
  debit: SideDraft
  credit: SideDraft
}

export interface EntryDraft {
  entryDate: string
  slipNo: string
  description: string
  memo: string
  rows: RowDraft[]
}

const EMPTY_SIDE: SideDraft = {
  account: null,
  taxCategoryId: null,
  taxAmount: null,
  amount: null,
  counterpartyId: null,
  departmentId: null,
  description: null,
  lineNo: null,
}

let nextKey = 1
export const emptyRow = (): RowDraft => ({ key: nextKey++, debit: EMPTY_SIDE, credit: EMPTY_SIDE })
export const emptyDraft = (entryDate = ''): EntryDraft => ({
  entryDate,
  slipNo: '',
  description: '',
  memo: '',
  rows: [emptyRow()],
})

/** 端末にしまっておいた書きかけを開く。行の key は、これから足す行と重ならないように振り直す。 */
export const reopenDraft = (draft: EntryDraft): EntryDraft => ({
  ...draft,
  rows: draft.rows.map((r) => ({ ...r, key: nextKey++ })),
})

/** 伝票に開く明細。取り込んだばかりの行など、無い項目は空のままにする。 */
type OpenedLine = Pick<EntryLineView, 'side' | 'accountId' | 'subAccountId'> &
  Partial<Omit<SideDraft, 'account'>>

const toSide = (l: OpenedLine | undefined): SideDraft =>
  l ? { ...EMPTY_SIDE, ...l, account: accountKey(l) } : EMPTY_SIDE

export const toRows = (lines: readonly OpenedLine[]): RowDraft[] =>
  pairLines(lines).map((p) => ({
    key: nextKey++,
    debit: toSide(p.debit),
    credit: toSide(p.credit),
  }))

export const draftOf = (e: EntryView): EntryDraft => ({
  entryDate: e.entryDate,
  slipNo: e.slipNo ?? '',
  description: e.description ?? '',
  memo: e.memo ?? '',
  rows: toRows(e.lines),
})

/** 取り込んだ下書きの相手の科目を、分けた形で開く。口座の行はそのまま残す。 */
export const slipOf = (d: DraftView, lines: readonly SplitLine[]): EntryDraft => ({
  ...emptyDraft(d.entryDate),
  description: d.description ?? '',
  rows: toRows([{ ...d.lines[0], lineNo: 1 }, ...lines]),
})

/** 取引の日を変える。飲食料品の税率が変わる日をまたいだら、軽減税率の税区分もその日のものに替える。 */
export function onDate(draft: EntryDraft, entryDate: string, masters: Masters): EntryDraft {
  const next = { ...draft, entryDate }
  if (foodTaxRate(draft.entryDate) === foodTaxRate(entryDate)) return next
  const move = (s: SideDraft): SideDraft => {
    if (!s.account) return s
    const taxCategoryId = taxCategoryOn(
      masters,
      s.taxCategoryId,
      parseAccountKey(s.account).accountId,
      entryDate,
    )
    return taxCategoryId === s.taxCategoryId ? s : { ...s, taxCategoryId, taxAmount: null }
  }
  return {
    ...next,
    rows: draft.rows.map((r) => ({ ...r, debit: move(r.debit), credit: move(r.credit) })),
  }
}

/** 登録済みの仕訳と同じ内容で、別の日の新しい仕訳を作る。 */
export function copyOf(e: EntryView, entryDate: string, masters: Masters): EntryDraft {
  const fresh = (s: SideDraft): SideDraft => ({ ...s, lineNo: null })
  const rows = toRows(e.lines).map((r) => ({
    ...r,
    debit: fresh(r.debit),
    credit: fresh(r.credit),
  }))
  return onDate(
    { ...emptyDraft(e.entryDate), description: e.description ?? '', rows },
    entryDate,
    masters,
  )
}

/**
 * 取り込んだ仕訳に、過去の仕訳の相手の科目を写す。口座の行（1行目）・日付・摘要は、明細のとおりに残す。
 * 金額が合わないときは、いちばん大きい行を口座の動きに合わせる。
 */
export function recallCounter(draft: EntryDraft, past: EntryView, masters: Masters): EntryDraft {
  const own = usedSides(draft).find((l) => l.value.lineNo === 1)
  if (!own) return draft
  const lines = usedSides(copyOf(past, draft.entryDate, masters))
  const theirs =
    lines.find((l) => l.side === own.side && l.value.account === own.value.account) ??
    lines.find((l) => l.side === own.side)
  const counter = lines.filter((l) => l !== theirs)
  const main = counter
    .filter((l) => l.side !== own.side)
    .reduce<(typeof counter)[number] | undefined>(
      (a, b) => (a && (a.value.amount ?? 0) >= (b.value.amount ?? 0) ? a : b),
      undefined,
    )
  const rest = counter.reduce(
    (sum, l) => (l === main ? sum : sum + (l.side === own.side ? 1 : -1) * (l.value.amount ?? 0)),
    own.value.amount ?? 0,
  )
  const fitted = counter.map((l) =>
    l === main && l.value.amount !== rest
      ? { ...l, value: { ...l.value, amount: rest > 0 ? rest : null, taxAmount: null } }
      : l,
  )
  const sides = pairLines([own, ...fitted])
  return {
    ...draft,
    rows: sides.map((p) => ({
      key: nextKey++,
      debit: p.debit?.value ?? EMPTY_SIDE,
      credit: p.credit?.value ?? EMPTY_SIDE,
    })),
  }
}

const isUsed = (s: SideDraft): boolean => s.account !== null || s.amount !== null

/** 日付のほかに何も入っていないか。 */
export const isBlankDraft = (draft: EntryDraft): boolean =>
  !draft.description &&
  !draft.memo &&
  !draft.slipNo &&
  !draft.rows.some((r) => isUsed(r.debit) || isUsed(r.credit))

function usedSides(draft: EntryDraft): { side: Side; row: number; value: SideDraft }[] {
  return draft.rows.flatMap((r, row) =>
    (['debit', 'credit'] as const)
      .filter((side) => isUsed(r[side]))
      .map((side) => ({ side, row, value: r[side] })),
  )
}

export function draftTotals(draft: EntryDraft): Record<Side, number> {
  const total = (side: Side) => draft.rows.reduce((sum, r) => sum + (r[side].amount ?? 0), 0)
  return { debit: total('debit'), credit: total('credit') }
}

const SIDE_LABEL: Record<Side, string> = { debit: '借方', credit: '貸方' }

/** 登録できない理由。無ければ null。 */
export function draftProblem(draft: EntryDraft): string | null {
  const used = usedSides(draft)
  if (used.length === 0) return '科目と金額を入力してください'
  if (!draft.entryDate) return '日付を入力してください'
  for (const { side, row, value } of used) {
    const at = draft.rows.length > 1 ? `${row + 1}行目の${SIDE_LABEL[side]}` : SIDE_LABEL[side]
    if (!value.account) return `${at}の科目を選んでください`
    if (!value.amount) return `${at}の金額を入力してください`
  }
  const { debit, credit } = draftTotals(draft)
  if (debit !== credit) return `借方と貸方が${yenText(Math.abs(debit - credit))}円合っていません`
  return null
}

export function draftInput(draft: EntryDraft): EntryInput {
  const lines = usedSides(draft)
    .sort((a, b) => (a.value.lineNo ?? Infinity) - (b.value.lineNo ?? Infinity) || 0)
    .map(({ side, value }): ManualEntryLineInput => ({
      side,
      ...parseAccountKey(value.account ?? ''),
      amount: value.amount ?? 0,
      taxCategoryId: value.taxCategoryId,
      taxAmount: value.taxAmount,
      counterpartyId: value.counterpartyId,
      departmentId: value.departmentId,
      description: value.description,
    }))
  return {
    entryDate: draft.entryDate,
    slipNo: draft.slipNo.trim() || null,
    description: draft.description.trim() || null,
    memo: draft.memo.trim() || null,
    lines,
  }
}
