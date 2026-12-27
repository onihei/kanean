import { useMemo } from 'react'
import { categoryOnDate } from '@kanean/shared'
import {
  api,
  type Account,
  type Counterparty,
  type Department,
  type SubAccount,
  type TaxCategory,
} from '../api.js'
import { isRare, subReading, wordsOf } from './accountWords.js'
import type { NamesOf } from './history.js'
import { searchTarget } from './kana.js'
import { shortTaxLabel } from './labels.js'
import { useQuery } from './query.js'
import type { ComboOption } from '../ui/inputs.js'

/** 入力欄の候補になるマスタ（有効なものだけ）。どの画面でも同じ値を使い回す。 */
export interface Masters {
  accounts: readonly Account[]
  subAccounts: readonly SubAccount[]
  taxCategories: readonly TaxCategory[]
  counterparties: readonly Counterparty[]
  departments: readonly Department[]
}

const EMPTY: Masters = {
  accounts: [],
  subAccounts: [],
  taxCategories: [],
  counterparties: [],
  departments: [],
}

export function useMasters(): Masters {
  const { data } = useQuery(
    'masters',
    null,
    async () => {
      const [accounts, subAccounts, taxCategories, counterparties, departments] = await Promise.all(
        [
          api.accounts(),
          api.subAccounts(),
          api.taxCategories(),
          api.counterparties(),
          api.departments(),
        ],
      )
      return { accounts, subAccounts, taxCategories, counterparties, departments }
    },
    true,
  )
  return data ?? EMPTY
}

/** 変更の記録に残した id から名前を引く。使わなくしたものは、一覧に無いので名前が出ない。 */
export function useNames(): NamesOf {
  const { accounts, subAccounts, counterparties, taxCategories } = useMasters()
  return {
    account: (accountId, subAccountId) => {
      const account = accounts.find((a) => a.id === accountId)?.name ?? '（使っていない科目）'
      const sub = subAccounts.find((s) => s.id === subAccountId)?.name
      return sub ? `${account} ／ ${sub}` : account
    },
    counterparty: (id) => counterparties.find((c) => c.id === id)?.name ?? '（使っていない取引先）',
    taxCategory: (id) =>
      shortTaxLabel(taxCategories.find((t) => t.id === id)?.label ?? '（使っていない税区分）'),
  }
}

/** 科目の欄の値。補助科目まで1つの欄で選ぶ。 */
export interface AccountRef {
  accountId: number
  subAccountId: number | null
}
export const accountKey = (ref: AccountRef): string =>
  ref.subAccountId == null ? `${ref.accountId}` : `${ref.accountId}/${ref.subAccountId}`
export function parseAccountKey(key: string): AccountRef {
  const [accountId, subAccountId] = key.split('/').map(Number)
  return { accountId, subAccountId: subAccountId ?? null }
}

/** 売上に入る科目か、経費（売上原価を含む）に入る科目か。どちらでもなければ null。 */
export const tradeOf = ({ section }: Pick<Account, 'section'>): 'sale' | 'purchase' | null =>
  section === '売上' ? 'sale' : section === '売上原価' || section === '経費' ? 'purchase' : null

/** 決算や、年度のはじめにだけ使う科目。支払いや入金の相手にはならない。 */
const CLOSING_ONLY = /商品棚卸高$|^減価償却|^貸倒引当金|^繰延資産償却$|^固定資産除却損$|^元入金$/
export const isPaidFor = ({ name }: Pick<Account, 'name'>): boolean => !CLOSING_ONLY.test(name)

/** 決まっている税区分を、その日の税率のものにする（飲食料品は 2027年4月から2年間だけ 1%）。 */
export function taxCategoryOn(
  masters: Masters,
  taxCategoryId: number | null,
  accountId: number,
  date: string,
): number | null {
  const category = masters.taxCategories.find((t) => t.id === taxCategoryId)
  const account = masters.accounts.find((a) => a.id === accountId)
  return category
    ? categoryOnDate(masters.taxCategories, category, date, account?.name ?? '').id
    : taxCategoryId
}

/** 科目を選んだときに入る税区分。補助科目の既定が科目の既定に勝つ。 */
export function defaultTaxCategory(
  masters: Masters,
  { accountId, subAccountId }: AccountRef,
  date: string,
): number | null {
  const sub = masters.subAccounts.find((s) => s.id === subAccountId)
  const account = masters.accounts.find((a) => a.id === accountId)
  const id =
    sub?.defaultTaxCategoryId ??
    account?.defaultTaxCategoryId ??
    masters.taxCategories.find((t) => t.code === 'OUT')?.id ??
    null
  return taxCategoryOn(masters, id, accountId, date)
}

/**
 * その科目の仕訳で、ふつうに選ぶ税区分。仕入と売上のどちらの科目かは、既定の税区分か、損益のどこに入る科目かで分かる。
 * 返品や事業区分の指定のような特別なものは入れない（既定がそうなっている科目では、同じ事業区分のものを入れる）。
 */
export function usualTaxCategories(masters: Masters, ref: AccountRef, date: string): TaxCategory[] {
  const account = masters.accounts.find((a) => a.id === ref.accountId)
  const standard = masters.taxCategories.find(
    (t) => t.id === defaultTaxCategory(masters, ref, date),
  )
  const side =
    standard && standard.direction !== 'none'
      ? standard.direction
      : ((account && tradeOf(account)) ?? 'none')
  return masters.taxCategories.filter((t) =>
    // 対象外は、科目の側（売上・仕入）で分けた税区分が2つある。どちらでも税額は同じなので、既定のほうだけを出す。
    t.taxability === 'out_of_scope'
      ? t.code === (standard?.taxability === 'out_of_scope' ? standard.code : 'OUT')
      : t.direction === side &&
        t.adjustment === 'none' &&
        (t.simplifiedCategory === null || t.simplifiedCategory === standard?.simplifiedCategory),
  )
}

/**
 * 科目の候補。補助科目は「科目 ／ 補助」の形で科目のすぐ後ろに並べ、補助の名前でも探せるようにする。
 * flow は、お金が出ていくのか入ってくるのか。分かっていれば、個人のお金を指す言葉（生活費など）で合うほうの科目を出す。
 */
export function accountOptions(
  { accounts, subAccounts }: Masters,
  filter: (account: Account) => boolean = () => true,
  flow?: 'in' | 'out',
): ComboOption[] {
  const subsOf = Map.groupBy(subAccounts, (s) => s.accountId)
  return accounts.filter(filter).flatMap((a) => {
    // よく使う科目を先に、使った回数が同じなら経費や売上を先に出す。
    const weight = a.usedCount + (a.reportType === 'PL' ? 0.5 : 0)
    const rare = isRare(a)
    return [
      {
        key: accountKey({ accountId: a.id, subAccountId: null }),
        label: a.name,
        hint: a.category === a.name ? '' : a.category,
        search: searchTarget(a.name, a.searchKey),
        words: wordsOf(a.name, flow),
        weight,
        rare,
      },
      ...(subsOf.get(a.id) ?? []).map((s) => ({
        key: accountKey({ accountId: a.id, subAccountId: s.id }),
        label: `${a.name} ／ ${s.name}`,
        search: searchTarget(a.name, a.searchKey, s.name, subReading(s.name)),
        weight,
        rare,
      })),
    ]
  })
}

export function useAccountOptions(): ComboOption[] {
  const masters = useMasters()
  return useMemo(() => accountOptions(masters), [masters])
}

export function useCounterpartyOptions(): ComboOption[] {
  const { counterparties } = useMasters()
  return useMemo(
    () =>
      counterparties.map((c) => ({
        key: String(c.id),
        label: c.name,
        search: searchTarget(c.name, c.nameKana, c.customerCode),
      })),
    [counterparties],
  )
}
