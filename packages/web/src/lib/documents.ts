import {
  daysBetween,
  DOCUMENT_LABELS,
  documentLineAmount,
  dueOn,
  foodTaxRate,
  isReducedRate,
  monthsBetween,
  shiftMonthNames,
  termBetween,
  type BusinessSettingsView,
  type Counterparty,
  type DocumentInput,
  type DocumentLineInput,
  type DocumentLineSuggestion,
  type DocumentReceipt,
  type DocumentType,
  type DocumentView,
} from '@kanean/shared'
import { dateText } from './date.js'
import { yen } from './format.js'

/** 請求書などの書類の、画面での扱い。 */

export { DOCUMENT_LABELS }

/** 書類ごとの、日付と期限の呼び名。 */
export const DATE_NAMES: Readonly<Record<DocumentType, { date: string; due: string | null }>> = {
  quote: { date: '見積日', due: '有効期限' },
  delivery: { date: '納品日', due: null },
  invoice: { date: '請求日', due: '支払期限' },
  receipt: { date: '領収日', due: null },
}

/** 支払条件の月（請求日の何か月後か）。 */
export const TERM_MONTHS = ['当月', '翌月', '翌々月', '3か月後'] as const

/** 取引先の支払条件の読み方（「翌月末」「翌々月10日」）。決めていなければ null。 */
export const termLabel = ({
  paymentTermMonth: month,
  paymentTermDay: day,
}: Pick<Counterparty, 'paymentTermMonth' | 'paymentTermDay'>): string | null =>
  month === null || day === null
    ? null
    : `${TERM_MONTHS[Number(month)] ?? `${month}か月後`}${day === '31' ? '末' : `${day}日`}`

// --- 編集中の書類 ---------------------------------------------------------------

export interface DraftLine extends DocumentLineInput {
  key: number
}
export interface DocumentDraft extends Omit<DocumentInput, 'lines'> {
  lines: DraftLine[]
}

let nextKey = 1
export const newLine = (line: Partial<DocumentLineInput> = {}): DraftLine => ({
  key: nextKey++,
  itemId: null,
  description: null,
  quantity: 1,
  unit: null,
  unitPrice: null,
  taxRate: 10,
  withholding: false,
  ...line,
})

/** 書類を編集できる形にする。金額だけの明細（以前の書類）は、数量1の単価にする。 */
export function toDraft(doc: DocumentInput): DocumentDraft {
  const {
    docType,
    docNo,
    counterpartyId,
    honorific,
    subject,
    issueDate,
    dueDate,
    revenueRecognitionDate,
    paymentInfo,
    remarks,
    memo,
    convertedFromId,
  } = doc
  return {
    docType,
    docNo,
    counterpartyId,
    honorific,
    subject,
    issueDate,
    dueDate,
    revenueRecognitionDate,
    paymentInfo,
    remarks,
    memo,
    convertedFromId,
    lines: doc.lines.map(
      ({
        itemId,
        description,
        deliveryDate,
        unitPrice,
        quantity,
        unit,
        amount,
        taxRate,
        withholding,
        deliveryDocNo,
      }) =>
        newLine({
          itemId,
          description,
          deliveryDate,
          unitPrice: unitPrice ?? (amount || null),
          quantity: quantity ?? 1,
          unit,
          taxRate,
          withholding,
          deliveryDocNo,
        }),
    ),
  }
}

export const toInput = ({ lines, ...doc }: DocumentDraft): DocumentInput => ({
  ...doc,
  lines: lines.map(({ key: _, ...line }) => line),
})

export const lineAmount = ({ unitPrice, quantity }: DocumentLineInput): number | null =>
  unitPrice == null || quantity == null ? null : documentLineAmount(unitPrice, quantity)

/** まだ何も書いていない書類か。 */
export const isBlank = (d: DocumentDraft): boolean =>
  !d.subject && d.lines.every((l) => !l.description && l.unitPrice == null)

/** 日付を直す。期限は同じ約束（翌月末など）のまま動かし、軽減税率の行はその日の税率にする。 */
export function withIssueDate(d: DocumentDraft, issueDate: string | null): DocumentDraft {
  if (!issueDate || !d.issueDate)
    return {
      ...d,
      issueDate,
      revenueRecognitionDate:
        d.revenueRecognitionDate &&
        (d.revenueRecognitionDate === d.issueDate ? issueDate : d.revenueRecognitionDate),
    }
  const moved = {
    ...d,
    issueDate,
    dueDate: d.dueDate && dueOn(issueDate, termBetween(d.issueDate, d.dueDate)),
  }
  return d.revenueRecognitionDate === d.issueDate ? withSaleDate(moved, issueDate) : moved
}

/** 支払期限を、ほかの書類と同じ約束（翌々月10日など）にする。 */
export const withTermOf = (
  d: DocumentDraft,
  { issueDate, dueDate }: Pick<DocumentInput, 'issueDate' | 'dueDate'>,
): DocumentDraft =>
  d.issueDate && issueDate && dueDate
    ? { ...d, dueDate: dueOn(d.issueDate, termBetween(issueDate, dueDate)) }
    : d

/**
 * 前回から写した文字の「11月分」のような月を、請求日に合わせて動かす。base は写したときの内容、from はいままでの請求日。
 * 写したあとに打ち直した文字は変えない。
 */
export function moveMonths(
  d: DocumentDraft,
  base: DocumentDraft,
  from: string,
  to: string,
): DocumentDraft {
  const move = (text: string | null | undefined, original: string | null | undefined) => {
    const on = (date: string) =>
      original && base.issueDate
        ? shiftMonthNames(original, monthsBetween(base.issueDate, date))
        : original
    return text && text === on(from) ? on(to) : text
  }
  return {
    ...d,
    subject: move(d.subject, base.subject),
    lines: d.lines.map((l) => ({
      ...l,
      description: move(l.description, base.lines.find((b) => b.key === l.key)?.description),
    })),
  }
}

/** 取引日（売上を立てる日）を直す。 */
export function withSaleDate(d: DocumentDraft, date: string | null): DocumentDraft {
  const from = d.revenueRecognitionDate
  const crossed = from && date && foodTaxRate(from) !== foodTaxRate(date)
  return {
    ...d,
    revenueRecognitionDate: date,
    lines: crossed
      ? d.lines.map((l) =>
          isReducedRate(l.taxRate) && l.taxRate === foodTaxRate(from)
            ? { ...l, taxRate: foodTaxRate(date) }
            : l,
        )
      : d.lines,
  }
}

/** 候補を選んだ明細。数量は書いてあるものを残す。 */
export function withSuggestion(
  line: DraftLine,
  { itemId, description, unitPrice, unit, taxRate, withholding }: DocumentLineSuggestion,
  date: string | null | undefined,
): DraftLine {
  return {
    ...line,
    itemId,
    description,
    unitPrice: unitPrice ?? line.unitPrice,
    unit: unit ?? line.unit,
    taxRate: date && isReducedRate(taxRate) ? foodTaxRate(date) : taxRate,
    withholding,
  }
}

/** 1行を from の位置から step だけ動かす。 */
export function moveLine(lines: readonly DraftLine[], from: number, step: number): DraftLine[] {
  const next = [...lines]
  next.splice(from + step, 0, ...next.splice(from, 1))
  return next
}

// --- 一覧 ------------------------------------------------------------------------

/** 書類に大きく書いた金額。請求書と領収書は、源泉徴収税額を引いた額。 */
export const headline = (d: DocumentView): number =>
  (d.total ?? 0) -
  (d.docType === 'invoice' || d.docType === 'receipt' ? (d.withholdingTotal ?? 0) : 0)

/** 入金待ちの請求書の、支払期限を過ぎた日数。過ぎていなければ 0。 */
export const daysOverdue = (d: DocumentView, today: string): number =>
  d.docType === 'invoice' && d.status === 'issued' && d.dueDate && d.dueDate < today
    ? daysBetween(d.dueDate, today)
    : 0

export interface StatusLabel {
  text: string
  kind: '' | 'warn' | 'error' | 'ok'
}
export function statusLabel(d: DocumentView, today: string): StatusLabel {
  if (d.status === 'draft') return { text: '下書き', kind: 'warn' }
  if (d.status === 'void') return { text: '削除済み', kind: '' }
  if (d.docType !== 'invoice') return { text: '発行済み', kind: '' }
  if (d.status === 'collected') return { text: '入金済み', kind: 'ok' }
  const late = daysOverdue(d, today)
  return late > 0 ? { text: `${late}日超過`, kind: 'error' } : { text: '入金待ち', kind: '' }
}

/**
 * 見ている年度の一覧に出す書類。前の年度の下書きと入金待ちの請求書は、片付くまで持ち越して出す。
 * まだ始めていない翌年の日付のものは、いちばん新しい年度に出す。
 */
export function documentsInYear(
  docs: readonly DocumentView[],
  year: { startDate: string; endDate: string },
  years: readonly { startDate: string }[],
): DocumentView[] {
  const isLatest = years.every((y) => y.startDate <= year.startDate)
  return docs.filter((d) => {
    if (d.issueDate && d.issueDate < year.startDate)
      return d.status === 'draft' || (d.docType === 'invoice' && d.status === 'issued')
    return isLatest || (d.issueDate !== null && d.issueDate <= year.endDate)
  })
}

/** 続けて片付ける、次の下書き。番号の順に進み、最後まで行ったら初めに戻る。 */
export function nextDraft(docs: readonly DocumentView[], id: number): DocumentView | undefined {
  const order = (d: DocumentView): string => d.docNo ?? ''
  const at = docs.find((d) => d.id === id)
  const drafts = docs
    .filter((d) => d.status === 'draft' && d.id !== id)
    .sort((a, b) => order(a).localeCompare(order(b), 'ja', { numeric: true }) || a.id - b.id)
  return (
    drafts.find((d) => at && order(d).localeCompare(order(at), 'ja', { numeric: true }) > 0) ??
    drafts[0]
  )
}

// --- 送るときの文面 ------------------------------------------------------------------

/** 書類を添えて送るメールの文面。overdue なら、期限を過ぎた請求書の入金を確かめてもらう文面。 */
export function mailText(
  doc: DocumentView,
  customer: Counterparty | undefined,
  issuer: BusinessSettingsView,
  overdue = false,
): string {
  const name = DOCUMENT_LABELS[doc.docType]
  const contact = [customer?.contactTitle, customer?.contactName && `${customer.contactName} 様`]
    .filter(Boolean)
    .join(' ')
  const facts: [string, string | null][] = [
    [
      doc.docType === 'quote'
        ? 'お見積金額'
        : doc.docType === 'receipt'
          ? '領収金額'
          : doc.docType === 'delivery'
            ? '合計金額'
            : 'ご請求金額',
      yen(headline(doc)),
    ],
    [doc.docType === 'quote' ? '有効期限' : 'お支払期限', doc.dueDate && dateText(doc.dueDate)],
  ]
  return [
    ...(contact
      ? [customer?.name, contact]
      : [`${customer?.name ?? ''} ${doc.honorific ?? ''}`.trim()]),
    '',
    'いつもお世話になっております。',
    `${[issuer.businessName, issuer.ownerName].filter(Boolean).join(' ')}です。`,
    '',
    ...(overdue
      ? [
          `${doc.subject ? `「${doc.subject}」の` : ''}${name}${doc.docNo ? `（${doc.docNo}）` : ''}について、お支払期限を過ぎておりますが、ご入金を確認できておりません。`,
          'お手数ですが、お支払いの状況をお知らせいただけますでしょうか。',
          '行き違いでお支払いいただいておりましたら、ご容赦ください。',
        ]
      : [
          `${doc.subject ? `「${doc.subject}」の` : ''}${name}をお送りします。`,
          'ご確認のほど、よろしくお願いいたします。',
        ]),
    '',
    ...facts.filter(([, v]) => v).map(([label, v]) => `${label}　${v}`),
    '',
    ...[
      issuer.businessName,
      issuer.ownerName,
      issuer.phone && `TEL ${issuer.phone}`,
      issuer.email,
    ].filter(Boolean),
  ].join('\n')
}

/** 入った額の読み方。 */
export function receiptText({ amount, withholding, fee, invoices }: DocumentReceipt): string {
  const others = invoices > 1 ? `ほか${invoices - 1}枚の請求書と合わせて` : ''
  const cuts = [
    withholding > 0 && `源泉徴収${yen(withholding)}`,
    fee > 0 && `振込手数料${yen(fee)}`,
  ]
    .filter(Boolean)
    .join('と')
  return `${others}${yen(amount)}が入りました${cuts && `（${cuts}を引かれた額）`}`
}

/** 「あと12日」「今日まで」「3日超過」。 */
export function dueText(dueDate: string, today: string): string {
  const left = daysBetween(today, dueDate)
  return left > 0 ? `あと${left}日` : left === 0 ? '今日まで' : `${-left}日超過`
}
