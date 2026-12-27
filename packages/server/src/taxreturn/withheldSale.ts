import {
  isYen,
  rewardWithholding,
  TRANSFER_FEE_LIMIT,
  withheldSaleEntries,
  yen,
  type WithheldSaleLine,
  type WithholdingSaleInput,
  type WithholdingSaleResult,
} from '@kanean/shared'
import { and, eq } from 'drizzle-orm'
import type { DataDb } from '../db/router.js'
import { journalEntries, journalLines } from '../db/data/schema.js'
import { requireAccountIdByName as accountIdByName } from '../db/lookups.js'
import { createManualEntry, type ManualEntryLineInput } from '../journal/manualEntry.js'
import { confirmSplit } from '../journal/split.js'
import { requireWithheldAccount } from '../journal/withheldAccount.js'
import { getOrCreateCounterpartySubAccount } from '../masters/subAccounts.js'

const DEPOSIT = '普通預金'
const SALE = '売上高'
const RECEIVABLE = '売掛金'
const FEE = '支払手数料'

/**
 * 源泉徴収された報酬の売上と、その入金を記帳する（accounting-spec §5。仕訳の形は {@link withheldSaleEntries}）。
 * 取り込んだ入金の下書き（draftId）があれば、それを入金の仕訳として確定する（入金を二重に記帳しない）。
 *
 * legalRisk:high — 源泉税率・基礎（本体/税込）は税理士サインオフ対象。
 */
export function recordWithheldSale(db: DataDb, input: WithholdingSaleInput): WithholdingSaleResult {
  const { gross, fee = 0, draftId } = input
  if (!isYen(gross) || gross <= 0) throw new Error('売上の額は1円以上で入れてください')
  // 税込の全額にかけた額が上限。1円の端数処理の違いは通す。
  const most = rewardWithholding(yen(gross)) + 1
  const withholding = input.withholding ?? rewardWithholding(yen(gross))
  if (!(Number.isSafeInteger(withholding) && withholding >= 0 && withholding <= most)) {
    throw new Error(
      `源泉徴収税額は0円から${most.toLocaleString('ja-JP')}円までで指定してください。売上の額と入金の額を確かめてください`,
    )
  }
  if (!(Number.isSafeInteger(fee) && fee >= 0 && fee <= TRANSFER_FEE_LIMIT))
    throw new Error(`振込手数料は${TRANSFER_FEE_LIMIT}円までで指定してください`)
  const deposit = gross - withholding - fee

  const draft = draftId === undefined ? undefined : depositDraft(db, draftId)
  if (draft && draft.amount !== deposit)
    throw new Error(
      `入金された額${draft.amount.toLocaleString('ja-JP')}円と合いません。売上の額を確かめてください`,
    )
  const paidOn = draft?.date ?? input.entryDate
  const soldOn = input.saleDate ?? paidOn
  if (soldOn > paidOn) throw new Error('仕事を終えた日が、入金日より後になっています')

  const description = input.description?.trim() || null
  const planned = withheldSaleEntries({ gross, withholding, fee, finishedEarlier: soldOn < paidOn })
  const linesOf = (lines: readonly WithheldSaleLine[]): ManualEntryLineInput[] =>
    lines.map(({ side, role, amount }) => ({ side, amount, ...placeOf(db, role, input) }))
  const book = (entryDate: string, lines: readonly WithheldSaleLine[]): number =>
    createManualEntry(db, {
      entryDate,
      description: description ?? '報酬売上（源泉徴収）',
      status: 'confirmed',
      lines: linesOf(lines),
    })

  return db.transaction(() => {
    const saleEntryId = planned.sale && book(soldOn, planned.sale)
    if (draftId !== undefined)
      confirmSplit(
        db,
        draftId,
        linesOf(planned.deposit.filter((l) => l.role !== 'deposit')),
        description,
      )
    return {
      entryId: draftId ?? book(paidOn, planned.deposit),
      saleEntryId,
      withholding: yen(withholding),
      deposit: yen(deposit),
    }
  })
}

/** 仕訳の役割に当たる科目と取引先。 */
function placeOf(
  db: DataDb,
  role: WithheldSaleLine['role'],
  { counterpartyId = null, depositAccountId, depositSubAccountId = null }: WithholdingSaleInput,
): Pick<ManualEntryLineInput, 'accountId' | 'subAccountId' | 'counterpartyId'> {
  switch (role) {
    case 'deposit':
      return {
        accountId: depositAccountId ?? accountIdByName(db, DEPOSIT),
        subAccountId: depositSubAccountId,
        counterpartyId,
      }
    case 'receivable': {
      const accountId = accountIdByName(db, RECEIVABLE)
      return {
        accountId,
        subAccountId:
          counterpartyId === null
            ? null
            : getOrCreateCounterpartySubAccount(db, accountId, counterpartyId),
        counterpartyId,
      }
    }
    case 'withheld':
      return { ...requireWithheldAccount(db), counterpartyId }
    case 'fee':
      return { accountId: accountIdByName(db, FEE) }
    case 'sale':
      return { accountId: accountIdByName(db, SALE), counterpartyId }
  }
}

/** 取り込んだ入金の下書き。 */
function depositDraft(db: DataDb, entryId: number): { date: string; amount: number } {
  const line = db
    .select({
      date: journalEntries.entryDate,
      side: journalLines.side,
      amount: journalLines.amount,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
    .where(and(eq(journalLines.entryId, entryId), eq(journalLines.lineNo, 1)))
    .get()
  if (line?.side !== 'debit') throw new Error('入金の仕訳ではありません')
  return line
}
