import { and, eq } from 'drizzle-orm'
import {
  autoJournalRules,
  counterparties,
  documents,
  journalLines,
  mappingHistory,
  openingBalances,
  prorationPayees,
  prorationSettings,
  rawTransactions,
  subAccounts,
} from '../db/data/schema.js'
import type { DataDb, DataTx } from '../db/router.js'
import { getCounterparty } from './counterparties.js'

/**
 * 2つに分かれて登録された同じ取引先を、1つにまとめる。from の仕訳・書類・補助科目をすべて into のものにする。
 * 金額も科目も変わらない（名前の付け替え）ので、締めた年度の仕訳も一緒に移す。from は、使わない取引先として残す。
 */
export function mergeCounterparties(db: DataDb, fromId: number, intoId: number): void {
  if (fromId === intoId) throw new Error('まとめる先に、別の取引先を選んでください')
  const from = getCounterparty(db, fromId)
  const into = getCounterparty(db, intoId)
  const now = new Date().toISOString()
  db.transaction((tx) => {
    tx.update(journalLines)
      .set({ counterpartyId: intoId })
      .where(eq(journalLines.counterpartyId, fromId))
      .run()
    tx.update(documents)
      .set({ counterpartyId: intoId })
      .where(eq(documents.counterpartyId, fromId))
      .run()
    mergeProration(tx, fromId, intoId)
    for (const sub of tx
      .select()
      .from(subAccounts)
      .where(eq(subAccounts.counterpartyId, fromId))
      .all()) {
      const same = tx
        .select()
        .from(subAccounts)
        .where(
          and(eq(subAccounts.accountId, sub.accountId), eq(subAccounts.counterpartyId, intoId)),
        )
        .get()
      if (same) mergeSubAccounts(tx, sub, same)
      else
        tx.update(subAccounts)
          .set({ counterpartyId: intoId, name: into.name, updatedAt: now })
          .where(eq(subAccounts.id, sub.id))
          .run()
    }
    // まとめる先に無いもの（フリガナ・登録番号・住所など）だけを移す。
    const filled = Object.fromEntries(
      FILLED.flatMap((key) => (into[key] === null && from[key] !== null ? [[key, from[key]]] : [])),
    )
    tx.update(counterparties)
      .set({ ...filled, isActive: true, updatedAt: now })
      .where(eq(counterparties.id, intoId))
      .run()
    tx.update(counterparties)
      .set({
        isActive: false,
        memo: [from.memo, `「${into.name}」にまとめた`].filter(Boolean).join('　'),
        updatedAt: now,
      })
      .where(eq(counterparties.id, fromId))
      .run()
  })
}

const FILLED = [
  'nameKana',
  'honorific',
  'customerCode',
  'invoiceRegNo',
  'paymentTermMonth',
  'paymentTermDay',
  'zip',
  'prefecture',
  'address1',
  'address2',
  'phone',
  'email',
  'ccEmail',
  'contactName',
  'contactTitle',
] as const

/** 支払先ごとの按分の割合。両方に決めてあれば、まとめる先の割合を使う。 */
function mergeProration(tx: DataTx, fromId: number, intoId: number): void {
  for (const payee of tx
    .select()
    .from(prorationPayees)
    .where(eq(prorationPayees.counterpartyId, fromId))
    .all()) {
    const same = tx
      .select({ id: prorationPayees.id })
      .from(prorationPayees)
      .where(
        and(
          eq(prorationPayees.settingId, payee.settingId),
          eq(prorationPayees.counterpartyId, intoId),
        ),
      )
      .get()
    if (same) tx.delete(prorationPayees).where(eq(prorationPayees.id, payee.id)).run()
    else
      tx.update(prorationPayees)
        .set({ counterpartyId: intoId })
        .where(eq(prorationPayees.id, payee.id))
        .run()
  }
}

type SubAccountRow = typeof subAccounts.$inferSelect

/** 同じ科目の補助科目を1つにする。開始残高は足し合わせ、明細を取り込む口座の登録は引き継ぐ。 */
function mergeSubAccounts(tx: DataTx, from: SubAccountRow, into: SubAccountRow): void {
  if (from.linkedAccountRef && into.linkedAccountRef)
    throw new Error(
      `「${from.name}」と「${into.name}」は、どちらも明細を取り込む口座・カードなので、1つにまとめられません`,
    )
  const [fromId, intoId] = [from.id, into.id]
  tx.update(journalLines)
    .set({ subAccountId: intoId })
    .where(eq(journalLines.subAccountId, fromId))
    .run()
  tx.update(autoJournalRules)
    .set({ resultSubAccountId: intoId })
    .where(eq(autoJournalRules.resultSubAccountId, fromId))
    .run()
  tx.update(mappingHistory)
    .set({ subAccountId: intoId })
    .where(eq(mappingHistory.subAccountId, fromId))
    .run()
  tx.update(prorationSettings)
    .set({ subAccountId: intoId })
    .where(eq(prorationSettings.subAccountId, fromId))
    .run()
  tx.update(rawTransactions)
    .set({ suggestedSubAccountId: intoId })
    .where(eq(rawTransactions.suggestedSubAccountId, fromId))
    .run()
  const signed = (b: { side: string; amount: number }) =>
    b.side === 'debit' ? b.amount : -b.amount
  for (const opening of tx
    .select()
    .from(openingBalances)
    .where(eq(openingBalances.subAccountId, fromId))
    .all()) {
    const same = tx
      .select()
      .from(openingBalances)
      .where(
        and(
          eq(openingBalances.fiscalYearId, opening.fiscalYearId),
          eq(openingBalances.subAccountId, intoId),
        ),
      )
      .get()
    tx.delete(openingBalances).where(eq(openingBalances.id, opening.id)).run()
    const total = signed(opening) + (same ? signed(same) : 0)
    if (same) tx.delete(openingBalances).where(eq(openingBalances.id, same.id)).run()
    if (total !== 0) {
      const { fiscalYearId, accountId } = opening
      tx.insert(openingBalances)
        .values({
          fiscalYearId,
          accountId,
          subAccountId: intoId,
          side: total > 0 ? 'debit' : 'credit',
          amount: Math.abs(total),
        })
        .run()
    }
  }
  tx.delete(subAccounts).where(eq(subAccounts.id, fromId)).run()
  const { linkedAccountRef, importSourceType } = from
  if (linkedAccountRef)
    tx.update(subAccounts)
      .set({ linkedAccountRef, importSourceType })
      .where(eq(subAccounts.id, intoId))
      .run()
}
