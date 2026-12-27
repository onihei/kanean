import type { BsSubAccountView } from '@kanean/shared'
import type { BsAccountView, OpeningBalancesResponse, OpeningBalanceView } from '../api.js'
import { accountKey } from './masters.js'

/** 開始残高の画面の組み立て。金額は、その科目のふだんの向き（資産は借方、負債は貸方）を正として扱う。 */

/** まだ残高が無くても、はじめから欄を出しておく科目。 */
const USUAL = ['現金', '普通預金', '売掛金', '未払金', '元入金']
/** そのうち、口座・カード・取引先ごとの欄も出しておくもの。 */
const SPLIT = ['普通預金', '売掛金', '未払金']

export interface OpeningRow {
  /** 科目と補助科目（accountKey）。 */
  key: string
  accountId: number
  subAccountId: number | null
  label: string
  amount: number | null
  balance: OpeningBalanceView | undefined
}

export interface OpeningAccount {
  account: BsAccountView
  /** その部の合計から引く科目（資産の部の減価償却累計額）。 */
  contra: boolean
  rows: OpeningRow[]
  total: number
}

export type OpeningSide = 'assets' | 'funding'
export const sideOf = (account: BsAccountView): OpeningSide =>
  account.part === '資産の部' ? 'assets' : 'funding'

const signed = (b: OpeningBalanceView | undefined, account: BsAccountView): number | null =>
  b ? (b.side === account.normalBalance ? b.amount : -b.amount) : null

/**
 * 欄を出す科目。残高のある科目・補助科目と、ふだん使う科目、added（この画面で足した欄）を出す。
 * 補助科目を分けている科目は、補助科目ごとの欄にする。
 */
export function openingAccounts(
  { accounts, subAccounts, balances }: OpeningBalancesResponse,
  added: ReadonlySet<string>,
): OpeningAccount[] {
  const byKey = new Map(balances.map((b) => [accountKey(b), b]))
  const subsOf = Map.groupBy(subAccounts, (s) => s.accountId)
  return accounts.flatMap((account) => {
    const row = (subAccountId: number | null, label: string): OpeningRow => {
      const key = accountKey({ accountId: account.id, subAccountId })
      const balance = byKey.get(key)
      return {
        key,
        accountId: account.id,
        subAccountId,
        label,
        amount: signed(balance, account),
        balance,
      }
    }
    const usual = USUAL.includes(account.name)
    const wanted = (r: OpeningRow): boolean => r.balance !== undefined || added.has(r.key)
    const all = (subsOf.get(account.id) ?? []).map((s) => row(s.id, s.name))
    // 取引先ごとに分けた売掛金などは数が多いので、残高のあるものだけ出す。
    const subs = SPLIT.includes(account.name) && all.length <= 6 ? all : all.filter(wanted)
    const own = row(null, account.name)
    const rows =
      subs.length === 0
        ? [own].filter((r) => usual || wanted(r))
        : wanted(own)
          ? [{ ...own, label: '補助科目なし' }, ...subs]
          : subs
    if (rows.length === 0) return []
    return [
      {
        account,
        contra: (account.normalBalance === 'credit') === (sideOf(account) === 'assets'),
        rows,
        total: rows.reduce((sum, r) => sum + (r.amount ?? 0), 0),
      },
    ]
  })
}

/** 明細を取り込む銀行の口座があるのに、口座に分けていない残高。口座をあとから足すと、ここに残る。to は、移す先が1つに決まるとき。 */
export const unsplitBanks = (
  { subAccounts }: OpeningBalancesResponse,
  accounts: readonly OpeningAccount[],
): { account: BsAccountView; amount: number; to: BsSubAccountView | null }[] =>
  accounts.flatMap(({ account, rows }) => {
    const amount = rows.find((r) => r.subAccountId === null)?.amount
    const banks =
      sideOf(account) === 'assets'
        ? subAccounts.filter((s) => s.accountId === account.id && s.linked)
        : []
    if (!amount || banks.length === 0) return []
    const empty = banks.filter((b) => !rows.some((r) => r.subAccountId === b.id && r.amount))
    const targets = empty.length > 0 ? empty : banks
    return [{ account, amount, to: targets.length === 1 ? targets[0] : null }]
  })

/** 左（資産）・右（負債と元入金）の合計。 */
export const sideTotal = (accounts: readonly OpeningAccount[], side: OpeningSide): number =>
  accounts
    .filter((a) => sideOf(a.account) === side)
    .reduce((sum, a) => sum + (a.contra ? -a.total : a.total), 0)

/** 入力した額を、保存する向きと金額にする。 */
export const toSide = (
  amount: number,
  normalBalance: string,
): { side: 'debit' | 'credit'; amount: number } => ({
  side: (normalBalance === 'debit') === amount >= 0 ? 'debit' : 'credit',
  amount: Math.abs(amount),
})
