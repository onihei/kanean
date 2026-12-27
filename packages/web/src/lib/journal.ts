import { MADE_ON, type EntryView, type ListEntriesFilter } from '@kanean/shared'
import { monthBounds, yen } from './format.js'
import { shortTaxLabel } from './labels.js'
import { accountKey, findIn, parseAccountKey, type Masters } from './masters.js'
import { useKept } from './query.js'
import { navigate } from '../nav/route.js'

/** 仕訳帳で選んでいる条件。month は 'YYYY-MM'、null は通年。 */
export interface JournalView {
  status: 'confirmed' | 'draft' | 'all'
  month: string | null
  q: string
  account: string | null
  counterpartyId: number | 'none' | null
  taxCategoryId: number | null
  amountMin: number | null
  amountMax: number | null
  order: 'asc' | 'desc'
  offset: number
  /** まとめて直す仕訳を選んでいるところ。 */
  selecting: boolean
}
export const ALL_ENTRIES: JournalView = {
  status: 'confirmed',
  month: null,
  q: '',
  account: null,
  counterpartyId: null,
  taxCategoryId: null,
  amountMin: null,
  amountMax: null,
  order: 'desc',
  offset: 0,
  selecting: false,
}

/** 仕訳帳の条件。ほかの画面からは、開く前に決めておける。 */
export const useJournalView = () => useKept<JournalView>('journal', ALL_ENTRIES)

/** 取引先の付いていない仕訳だけを、仕訳帳でまとめて直せるように開く。 */
export function useOpenUnnamed(): (account: string) => void {
  const [, setView] = useJournalView()
  return (account) => {
    setView({ ...ALL_ENTRIES, account, counterpartyId: 'none', selecting: true })
    navigate({ tab: 'journal' })
  }
}

export function toFilter(v: JournalView): ListEntriesFilter {
  return {
    status: v.status,
    ...(v.month ? monthBounds(v.month) : {}),
    q: v.q,
    ...(v.account ? parseAccountKey(v.account) : {}),
    counterpartyId: v.counterpartyId,
    taxCategoryId: v.taxCategoryId,
    amountMin: v.amountMin,
    amountMax: v.amountMax,
    order: v.order,
  }
}

/** 紙の仕訳帳に書く、絞り込みの条件。後から見て、何の一覧か分かるように書く（月と状態は、ここには入れない）。 */
export function describeView(
  { q, account, counterpartyId, taxCategoryId, amountMin, amountMax }: JournalView,
  masters: Masters,
): string[] {
  const ref = account ? parseAccountKey(account) : null
  const names = ref && [
    findIn(masters, 'accounts', ref.accountId)?.name,
    findIn(masters, 'subAccounts', ref.subAccountId)?.name,
  ]
  const tax = masters.taxCategories.find((t) => t.id === taxCategoryId)
  return [
    q && `「${q}」で探したもの`,
    names && `科目: ${names.filter(Boolean).join(' ／ ')}`,
    counterpartyId != null &&
      `取引先: ${counterpartyId === 'none' ? 'なし' : (findIn(masters, 'counterparties', counterpartyId)?.name ?? '')}`,
    tax && `税区分: ${shortTaxLabel(tax.label)}`,
    (amountMin !== null || amountMax !== null) &&
      `金額: ${[amountMin === null ? '' : yen(amountMin), amountMax === null ? '' : yen(amountMax)].join('〜')}`,
  ].filter((t) => typeof t === 'string' && t !== '') as string[]
}

/** まとめて直せない仕訳なら、その理由。 */
export function fixedElsewhere({
  source,
  payment,
}: Pick<EntryView, 'source' | 'payment'>): string | null {
  const screen = source === 'invoice' || payment ? '請求書' : MADE_ON[source]?.label
  return screen ? `${screen}の画面で入れた仕訳なので、ここでは直せません` : null
}

/** 選んだ仕訳で使っている科目（と補助科目）。件数の多い順。 */
export interface UsedAccount {
  key: string
  label: string
  count: number
  amount: number
}
export function usedAccounts(entries: readonly EntryView[]): UsedAccount[] {
  const found = new Map<string, UsedAccount>()
  for (const { lines } of entries) {
    const seen = new Set<string>()
    for (const l of lines) {
      const key = accountKey(l)
      const row = found.get(key) ?? {
        key,
        label: l.subAccountName ? `${l.accountName} ／ ${l.subAccountName}` : l.accountName,
        count: 0,
        amount: 0,
      }
      if (!seen.has(key)) row.count++
      seen.add(key)
      row.amount += l.amount
      found.set(key, row)
    }
  }
  return [...found.values()].sort((a, b) => b.count - a.count || b.amount - a.amount)
}
