import { and, asc, eq, gte, inArray, isNull, lte, ne, or } from 'drizzle-orm'
import {
  explainShort,
  yen,
  type BookedPayment,
  type DocumentDetail,
  type DraftSuggestion,
  type InvoiceGap,
  type PaidShort,
} from '@kanean/shared'
import type { DataDb } from '../db/router.js'
import {
  accountCategories,
  accounts,
  counterparties,
  documents,
  fiscalYears,
  journalEntries,
  journalLines,
  statementItems,
} from '../db/data/schema.js'
import { requireAccountIdByName, requireFiscalYear } from '../db/lookups.js'
import { mentionsName } from '../journal/bankText.js'
import { confirmEntryIn } from '../journal/confirm.js'
import { resolveLineTax } from '../journal/lineTax.js'
import { requireWithheldAccount } from '../journal/withheldAccount.js'
import {
  findCounterpartySubAccount,
  getOrCreateCounterpartySubAccount,
} from '../masters/subAccounts.js'
import { totalsBySub } from '../reports/base.js'

/**
 * 発行済みの請求書と、口座への入金の突き合わせ（accounting-spec §5）。
 * 取り込んだ入金の下書きをそのまま売掛金の回収として確定するので、入金を二重に記帳しない。
 */

export interface OpenInvoice {
  id: number
  docNo: string | null
  counterpartyId: number | null
  counterpartyName: string | null
  counterpartyKana: string | null
  issueDate: string | null
  dueDate: string | null
  /** 売掛金に計上した額（総額−源泉所得税）。 */
  receivable: number
  /** 請求書で、もう源泉徴収税額を引いてある。 */
  withheld: boolean
}
export interface Deposit {
  id: number
  date: string
  amount: number
  description: string
  /** 前に確定した入金などから分かっている、振り込んだ取引先。 */
  payerId?: number | null
}
export interface InvoiceMatch extends PaidShort {
  documentIds: number[]
  confidence: 'high' | 'medium'
}

/** 入金の額が、これらの請求書の入金として説明できるか。差し引かれた手数料や、請求書に書かなかった源泉徴収があれば分ける。 */
const paidShort = (
  docs: readonly Pick<OpenInvoice, 'receivable' | 'withheld'>[],
  amount: number,
): PaidShort | null =>
  explainShort(
    yen(docs.reduce((sum, d) => sum + d.receivable, 0)),
    yen(amount),
    docs.some((d) => d.withheld),
  )

/**
 * 入金ごとに、回収とみられる請求書を1組だけ選ぶ（純関数）。
 * - 名義が合い、金額が請求額と同じ（または振込手数料・源泉徴収の分だけ少ない）: 確か
 * - 名義は合うが請求書が複数: その取引先の未入金をまとめた額で見る
 * - 名義が読めなくても、同じ額の請求書が1枚だけならそれを候補に出す（確かめてもらう）
 * 古い入金・古い請求書から順に組み、同じ請求書を2度使わない。
 */
export function matchDeposits(
  deposits: readonly Deposit[],
  invoices: readonly OpenInvoice[],
): Map<number, InvoiceMatch> {
  const open = new Map(
    [...invoices]
      .sort((a, b) => (a.issueDate ?? '').localeCompare(b.issueDate ?? '') || a.id - b.id)
      .map((i) => [i.id, i]),
  )
  const matches = new Map<number, InvoiceMatch>()
  const settle = (
    deposit: Deposit,
    docs: readonly OpenInvoice[],
    confidence: 'high' | 'medium',
  ) => {
    const short = paidShort(docs, deposit.amount)
    if (!short) return
    matches.set(deposit.id, { documentIds: docs.map((d) => d.id), ...short, confidence })
    for (const d of docs) open.delete(d.id)
  }
  const issued = (deposit: Deposit) =>
    [...open.values()].filter((i) => (i.issueDate ?? '') <= deposit.date)
  const ordered = [...deposits].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id)

  // 名義で決まるものを先に全部組む（金額だけの一致に請求書を取られないように）。
  for (const deposit of ordered) {
    const theirs = issued(deposit).filter(
      (i) =>
        (deposit.payerId != null && i.counterpartyId === deposit.payerId) ||
        mentionsName(deposit.description, [i.counterpartyKana, i.counterpartyName]),
    )
    const one =
      theirs.find((i) => i.receivable === deposit.amount) ??
      theirs.find((i) => paidShort([i], deposit.amount))
    if (one) settle(deposit, [one], 'high')
    else if (theirs.length > 1) settle(deposit, theirs, 'high')
  }
  for (const deposit of ordered) {
    if (matches.has(deposit.id)) continue
    const same = issued(deposit).filter((i) => i.receivable === deposit.amount)
    if (same.length === 1) settle(deposit, same, 'medium')
  }
  return matches
}

/** 発行済みで、まだ入金になっていない請求書。 */
export function listOpenInvoices(db: DataDb): OpenInvoice[] {
  return db
    .select({
      id: documents.id,
      docNo: documents.docNo,
      counterpartyId: documents.counterpartyId,
      counterpartyName: counterparties.name,
      counterpartyKana: counterparties.nameKana,
      issueDate: documents.issueDate,
      dueDate: documents.dueDate,
      total: documents.total,
      withholdingTotal: documents.withholdingTotal,
    })
    .from(documents)
    .leftJoin(counterparties, eq(documents.counterpartyId, counterparties.id))
    .where(and(eq(documents.docType, 'invoice'), eq(documents.status, 'issued')))
    .orderBy(asc(documents.issueDate), asc(documents.id))
    .all()
    .map(({ total, withholdingTotal, ...doc }) => ({
      ...doc,
      receivable: (total ?? 0) - (withholdingTotal ?? 0),
      withheld: (withholdingTotal ?? 0) > 0,
    }))
}

/**
 * 記帳済みの入金のうち、この請求書のものとみられる仕訳（古い順）。売掛金をちょうど請求額だけ減らし、
 * まだどの請求書とも結び付いていないもの。取引先を付けずに入れた分も、あとから直せる年度なら含める。
 * 返品や貸倒れも売掛金を減らすので、借方に入金先（貸借の科目）があるものに限る。
 */
export function bookedPayments(
  db: DataDb,
  doc: Pick<DocumentDetail, 'counterpartyId' | 'issueDate' | 'totals'>,
): (BookedPayment & { subAccountId: number | null })[] {
  const accountId = requireAccountIdByName(db, '売掛金')
  const theirs =
    doc.counterpartyId === null
      ? null
      : findCounterpartySubAccount(db, accountId, doc.counterpartyId)
  const { accountId: debited, entryId, side } = journalLines
  const deposits = db
    .select({ entryId })
    .from(journalLines)
    .innerJoin(accounts, eq(debited, accounts.id))
    .innerJoin(statementItems, eq(accounts.statementItemId, statementItems.id))
    .innerJoin(accountCategories, eq(statementItems.categoryId, accountCategories.id))
    .where(and(eq(side, 'debit'), eq(accountCategories.reportType, 'BS'), ne(debited, accountId)))
  return db
    .select({
      entryId: journalEntries.id,
      date: journalEntries.entryDate,
      description: journalEntries.description,
      subAccountId: journalLines.subAccountId,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
    .innerJoin(fiscalYears, eq(journalEntries.fiscalYearId, fiscalYears.id))
    .leftJoin(documents, eq(documents.paymentEntryId, journalEntries.id))
    .where(
      and(
        eq(journalLines.accountId, accountId),
        eq(journalLines.side, 'credit'),
        eq(journalLines.amount, doc.totals.receivable),
        or(
          theirs == null ? undefined : eq(journalLines.subAccountId, theirs),
          and(isNull(journalLines.subAccountId), eq(fiscalYears.status, 'open')),
        ),
        or(
          isNull(journalLines.counterpartyId),
          doc.counterpartyId === null
            ? undefined
            : eq(journalLines.counterpartyId, doc.counterpartyId),
        ),
        eq(journalEntries.status, 'confirmed'),
        ne(journalEntries.source, 'invoice'),
        gte(journalEntries.entryDate, doc.issueDate ?? ''),
        inArray(journalEntries.id, deposits),
        isNull(documents.id),
      ),
    )
    .orderBy(
      isNull(journalLines.subAccountId),
      asc(journalEntries.entryDate),
      asc(journalEntries.id),
    )
    .all()
}

/**
 * 売掛金の残高が、入金待ちの請求書の合計より少ない取引先。入金を仕訳に入れただけで、請求書と結び付けていないと起きる。
 * 残高のほうが多いのは、請求書を作らずに計上した売上や開始残高があるだけなので、知らせない。
 * マイナスの残高は {@link oddBalances} が知らせる。
 */
export function invoiceGaps(db: DataDb, fiscalYearId: number): InvoiceGap[] {
  const { endDate } = requireFiscalYear(db, fiscalYearId)
  const accountId = requireAccountIdByName(db, '売掛金')
  const totals = totalsBySub(db, fiscalYearId).get(accountId)
  const waiting = db
    .select({
      id: documents.id,
      counterpartyId: counterparties.id,
      name: counterparties.name,
      total: documents.total,
      withholdingTotal: documents.withholdingTotal,
    })
    .from(documents)
    .innerJoin(counterparties, eq(documents.counterpartyId, counterparties.id))
    .innerJoin(journalEntries, eq(documents.journalEntryId, journalEntries.id))
    .where(
      and(
        eq(documents.docType, 'invoice'),
        eq(documents.status, 'issued'),
        lte(journalEntries.entryDate, endDate),
      ),
    )
    .orderBy(asc(documents.issueDate), asc(documents.id))
    .all()
  return [...new Set(waiting.map((d) => d.counterpartyId))].flatMap(
    (counterpartyId): InvoiceGap[] => {
      const theirs = waiting
        .filter((d) => d.counterpartyId === counterpartyId)
        .map((d) => ({ ...d, receivable: (d.total ?? 0) - (d.withholdingTotal ?? 0) }))
      const { debit, credit } = totals?.get(
        findCounterpartySubAccount(db, accountId, counterpartyId) ?? null,
      ) ?? { debit: 0, credit: 0 }
      const short = theirs.reduce((sum, d) => sum + d.receivable, 0) - (debit - credit)
      if (short <= 0 || debit < credit) return []
      const same =
        theirs.find((d) => d.receivable === short) ?? (theirs.length === 1 ? theirs[0] : undefined)
      return [
        { counterpartyId, name: theirs[0].name, short: yen(short), documentId: same?.id ?? null },
      ]
    },
  )
}

/** 入金の下書きに出す候補（下書きの id ごと）。 */
export function invoiceSuggestions(
  db: DataDb,
  deposits: readonly Deposit[],
): Map<number, DraftSuggestion> {
  if (deposits.length === 0) return new Map()
  const invoices = listOpenInvoices(db)
  const byId = new Map(invoices.map((i) => [i.id, i]))
  return new Map(
    [...matchDeposits(deposits, invoices)].map(([entryId, match]) => {
      const docs = match.documentIds.map((id) => byId.get(id)!)
      const name = docs[0].counterpartyName
      const label = [
        name,
        docs.length > 1 ? `請求書${docs.length}枚` : docs[0].docNo && `請求書 ${docs[0].docNo}`,
      ]
        .filter(Boolean)
        .join('　')
      return [
        entryId,
        {
          kind: 'invoice',
          ...match,
          label: label || '請求書',
          receivable: docs.reduce((s, d) => s + d.receivable, 0),
        },
      ]
    }),
  )
}

/**
 * 取り込んだ入金の下書きを、請求書の回収として確定する。
 * 借) 預金［入金額］ 事業主貸/源泉所得税［請求書に書かずに引かれた源泉徴収］ 支払手数料［差し引かれた手数料］ / 貸) 売掛金［請求書ごと］
 */
export function settleDeposit(db: DataDb, entryId: number, documentIds: readonly number[]): void {
  const entry = db.select().from(journalEntries).where(eq(journalEntries.id, entryId)).all()[0]
  if (!entry) throw new Error(`仕訳 ${entryId} が見つかりません`)
  if (entry.status !== 'draft')
    throw new Error('確定済みの仕訳は請求書の入金にできません（先に確定を取り消してください）')
  const deposit = db
    .select()
    .from(journalLines)
    .where(and(eq(journalLines.entryId, entryId), eq(journalLines.lineNo, 1)))
    .all()[0]
  if (deposit?.side !== 'debit') throw new Error('入金の仕訳ではありません')

  const ids = [...new Set(documentIds)]
  if (ids.length === 0) throw new Error('請求書を選んでください')
  const docs = db
    .select()
    .from(documents)
    .where(inArray(documents.id, ids))
    .orderBy(asc(documents.id))
    .all()
  if (docs.length !== ids.length) throw new Error('請求書が見つかりません')
  if (docs.some((d) => d.docType !== 'invoice' || d.status !== 'issued'))
    throw new Error('発行済みで入金待ちの請求書だけを選んでください')
  const invoices = docs.map((d) => ({
    receivable: (d.total ?? 0) - (d.withholdingTotal ?? 0),
    withheld: (d.withholdingTotal ?? 0) > 0,
  }))
  const short = paidShort(invoices, deposit.amount)
  if (!short)
    throw new Error(
      `入金額と請求額が合いません（請求額 ${invoices.reduce((sum, i) => sum + i.receivable, 0).toLocaleString('ja-JP')}円、入金 ${deposit.amount.toLocaleString('ja-JP')}円）`,
    )
  const { withholding, fee } = short

  const arId = requireAccountIdByName(db, '売掛金')
  const feeAccountId = requireAccountIdByName(db, '支払手数料')
  const feeTax = resolveLineTax(db, {
    accountId: feeAccountId,
    amount: yen(fee),
    date: entry.entryDate,
  })
  const subs = docs.map((d) =>
    d.counterpartyId == null ? null : getOrCreateCounterpartySubAccount(db, arId, d.counterpartyId),
  )
  const outOfScope = resolveLineTax(db, { accountId: arId, amount: yen(0), date: entry.entryDate })
  const now = new Date().toISOString()
  db.transaction((tx) => {
    for (const line of tx
      .select()
      .from(journalLines)
      .where(eq(journalLines.entryId, entryId))
      .all()) {
      if (line.id !== deposit.id) tx.delete(journalLines).where(eq(journalLines.id, line.id)).run()
    }
    const lines = docs.map((d, i) => ({
      side: 'credit',
      accountId: arId,
      subAccountId: subs[i] as number | null,
      counterpartyId: d.counterpartyId,
      taxCategoryId: outOfScope.taxCategoryId,
      taxAmount: null as number | null,
      amount: invoices[i].receivable,
    }))
    if (withholding > 0)
      lines.push({
        side: 'debit',
        ...requireWithheldAccount(db),
        counterpartyId: docs[0].counterpartyId,
        taxCategoryId: outOfScope.taxCategoryId,
        taxAmount: null,
        amount: withholding,
      })
    if (fee > 0)
      lines.push({
        side: 'debit',
        accountId: feeAccountId,
        subAccountId: null,
        counterpartyId: null,
        ...feeTax,
        amount: fee,
      })
    tx.insert(journalLines)
      .values(lines.map((l, i) => ({ ...l, entryId, lineNo: i + 2, prorationApplied: false })))
      .run()
    tx.update(documents)
      .set({ status: 'collected', paymentEntryId: entryId, updatedAt: now })
      .where(inArray(documents.id, ids))
      .run()
    confirmEntryIn(tx, entryId)
  })
}
