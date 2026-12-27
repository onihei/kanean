import { foldText, institutionOf, SERVICE_ACCOUNTS, type ServiceKind } from '@kanean/shared'
import type { Masters } from './masters.js'

/** 明細を取り込む口座として続きにできる補助科目（まだ、どの銀行・カードにもつないでいないもの）。 */
export interface OpenAccount {
  id: number
  name: string
  accountName: string
  /** 取引先ごとに分けるための補助科目。 */
  partner: boolean
}

export const openAccounts = (
  { accounts, subAccounts }: Masters,
  kind: ServiceKind,
): OpenAccount[] =>
  subAccounts.flatMap((s) => {
    const accountName = accounts.find((a) => a.id === s.accountId)?.name
    return s.linkedAccountRef === null &&
      accountName &&
      SERVICE_ACCOUNTS[kind].includes(accountName)
      ? [{ id: s.id, name: s.name, accountName, partner: s.counterpartyId !== null }]
      : []
  })

const plain = (text: string): string => foldText(text).replace(/[\s・()/_-]/g, '')
const [BANK, CARD] = ['銀行', 'カード'].map(plain)

/**
 * 追加する銀行・カードと同じものらしい補助科目。names はその銀行・カードの名前（前の名前も）。
 * ぴったり同じ名前があればそれだけを、無ければ「楽天銀行 第一支店」や「三菱UFJ」のように片方が片方を含むものを返す。
 */
export function sameService(
  open: readonly OpenAccount[],
  names: readonly string[],
  kind: ServiceKind,
): OpenAccount[] {
  const wanted = names.map(plain).filter((n) => n.length > 1)
  const exact = open.filter((s) => wanted.includes(plain(s.name)))
  if (exact.length > 0) return exact
  return open.filter((s) => {
    const name = plain(s.name)
    if (
      name.length < 2 ||
      (kind !== 'card' && name.includes(CARD)) ||
      (kind !== 'bank' && name.includes(BANK))
    )
      return false
    // 「PayPay」を足すときに「PayPay銀行」を同じものと取り違えない
    const known = institutionOf(s.name)
    return (
      (!known || names.some((n) => n === known.name)) &&
      wanted.some((w) => name.includes(w) || w.includes(name))
    )
  })
}
