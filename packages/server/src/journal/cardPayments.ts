import { INSTITUTIONS, institutionOf, type DraftView, type ServiceKind } from '@kanean/shared'
import { and, eq, isNotNull } from 'drizzle-orm'
import { accounts, subAccounts } from '../db/data/schema.js'
import type { DataDb } from '../db/router.js'
import { SUSPENSE_ACCOUNT } from '../import/precondition.js'
import { customSourceType } from '../import/types.js'
import { listImportFormats } from '../masters/importFormats.js'
import { catalogBySourceType, SERVICE_CATALOG, serviceKind } from '../services/catalog.js'
import { foldBankText } from './bankText.js'

/**
 * 銀行やカードの明細に出る、カード会社・通販への支払い。
 *
 * 明細を取り込んでいるカードなら、利用したときに立てた未払金の精算になる（費用にすると二重計上になる）。
 * まだ取り込んでいないカードなら、何に使ったかが分からないので、カードの明細を取り込むように勧める。
 */
export interface Payee {
  /** 補助科目の id。 */
  id: number
  accountId: number
  name: string
  words: readonly string[]
  /** 口座・カードに追加した日時。 */
  since: string
}

/** 明細を取り込んでいるカード・通販。 */
export function linkedPayees(db: DataDb, kinds: readonly ServiceKind[]): Payee[] {
  if (kinds.length === 0) return []
  const formats = new Map(listImportFormats(db).map((f) => [customSourceType(f.id), f.name]))
  return db
    .select({
      id: subAccounts.id,
      accountId: subAccounts.accountId,
      name: subAccounts.name,
      since: subAccounts.createdAt,
      sourceType: subAccounts.importSourceType,
      normalBalance: accounts.normalBalance,
    })
    .from(subAccounts)
    .innerJoin(accounts, eq(subAccounts.accountId, accounts.id))
    .where(and(eq(subAccounts.isActive, true), isNotNull(subAccounts.linkedAccountRef)))
    .all()
    .filter((s) => kinds.includes(serviceKind(s.sourceType, s.normalBalance)))
    .map(({ sourceType, normalBalance: _, ...payee }) => {
      // CSV の読み方を登録したカードは、付けた名前か、よく使われるカードなら知られている名義（半角カナで届く）で見分ける。
      const known = institutionOf(formats.get(sourceType ?? '') ?? '') ?? institutionOf(payee.name)
      const words = catalogBySourceType(sourceType)?.payeeNames ?? [
        payee.name,
        ...(known?.payeeNames ?? []),
      ]
      return { ...payee, words: words.map(foldBankText).filter((w) => w.length >= 3) }
    })
}

/** デビットカードの利用。「JCBデビット」のようにカード会社の名前が入るが、カードの引き落としではない。 */
const DEBIT_CARD = /デビツト|DEBIT/

/** 摘要に名義が出てくる支払先。 */
export function payeeIn<T extends { words: readonly string[] }>(
  description: string,
  payees: readonly T[],
): T | undefined {
  const text = foldBankText(description)
  return DEBIT_CARD.test(text)
    ? undefined
    : payees.find((p) => p.words.some((w) => text.includes(w)))
}

const KNOWN_CARDS = [
  ...SERVICE_CATALOG.filter((s) => s.kind === 'card').map((s) => ({
    name: s.label,
    names: s.payeeNames ?? [],
  })),
  ...INSTITUTIONS.filter((i) => i.kind === 'card').map((i) => ({
    name: i.name,
    names: i.payeeNames ?? [],
  })),
].map(({ name, names }) => ({ name, words: [name, ...names].map(foldBankText) }))

/** 引き落としの名義が知られているカード。 */
export const knownCardIn = (description: string): string | undefined =>
  payeeIn(description, KNOWN_CARDS)?.name

/** 科目を推測できなかった下書きのうち、明細を取り込んでいないカードの引き落とし（下書きの id → カードの名前）。 */
export function unlinkedCards(db: DataDb, drafts: readonly DraftView[]): Map<number, string> {
  const targets = drafts.filter(
    (d) =>
      d.rawId !== null &&
      d.source !== 'transfer' &&
      d.lines.length === 2 &&
      d.lines[0].side === 'credit' &&
      d.lines[1].accountName === SUSPENSE_ACCOUNT,
  )
  if (targets.length === 0) return new Map()
  const banks = new Set(
    db
      .select({
        id: subAccounts.id,
        sourceType: subAccounts.importSourceType,
        normalBalance: accounts.normalBalance,
      })
      .from(subAccounts)
      .innerJoin(accounts, eq(subAccounts.accountId, accounts.id))
      .where(isNotNull(subAccounts.linkedAccountRef))
      .all()
      .filter((s) => serviceKind(s.sourceType, s.normalBalance) === 'bank')
      .map((s) => s.id),
  )
  return new Map(
    targets.flatMap((d) => {
      const name = banks.has(d.lines[0].subAccountId ?? 0)
        ? knownCardIn(d.description ?? '')
        : undefined
      return name ? [[d.id, name] as const] : []
    }),
  )
}
