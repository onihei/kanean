import type { AuditAction, AuditLogView, EntrySnapshot } from '@kanean/shared'
import { slashDate } from './date.js'
import { yenText } from './format.js'

/** 仕訳の、訂正・削除の記録の見せ方。 */

export const ACTION_LABEL: Record<AuditAction, string> = {
  update: '訂正',
  unconfirm: '確定の取り消し',
  delete: '削除',
}

/** 「2026/3/1 14:05」。 */
export const dateTime = (iso: string): string =>
  new Date(iso).toLocaleString('ja-JP', { dateStyle: 'medium', timeStyle: 'short' })

/** 記録に残した id から、いまの名前を引く。 */
export interface NamesOf {
  account: (accountId: number, subAccountId: number | null) => string
  counterparty: (id: number) => string
  taxCategory: (id: number) => string
}

const linesText = ({ lines }: EntrySnapshot, nameOf: NamesOf['account']): string =>
  (['debit', 'credit'] as const)
    .map((side) =>
      lines
        .filter((l) => l.side === side)
        .map((l) => `${nameOf(l.accountId, l.subAccountId)} ${yenText(l.amount)}`)
        .join('・'),
    )
    .join(' / ')

/** 仕訳の行に付いているものの名前を、重ねずに並べる。 */
const namesText = (
  { lines }: EntrySnapshot,
  idOf: (line: EntrySnapshot['lines'][number]) => number | null,
  nameOf: (id: number) => string,
): string => [...new Set(lines.flatMap((l) => idOf(l) ?? []))].map(nameOf).join('・') || '（なし）'

/** 訂正で変わったことを、1つずつ文にする。 */
export function describeChange(
  { action, before, after }: Pick<AuditLogView, 'action' | 'before' | 'after'>,
  names: NamesOf,
): string[] {
  if (action !== 'update' || !before || !after) return []
  const change = (label: string, a: string, b: string) => (a === b ? [] : [`${label}: ${a} → ${b}`])
  return [
    ...change('日付', slashDate(before.entry.entryDate), slashDate(after.entry.entryDate)),
    ...change(
      '摘要',
      before.entry.description ?? '（なし）',
      after.entry.description ?? '（なし）',
    ),
    ...change('科目・金額', linesText(before, names.account), linesText(after, names.account)),
    ...change(
      '取引先',
      namesText(before, (l) => l.counterpartyId, names.counterparty),
      namesText(after, (l) => l.counterpartyId, names.counterparty),
    ),
    ...change(
      '税区分',
      namesText(before, (l) => l.taxCategoryId, names.taxCategory),
      namesText(after, (l) => l.taxCategoryId, names.taxCategory),
    ),
  ]
}

/** 仕訳の金額（借方の合計）。 */
export const amountOf = ({ lines }: EntrySnapshot): number =>
  lines.reduce((sum, l) => (l.side === 'debit' ? sum + l.amount : sum), 0)
