import { and, asc, desc, eq, isNotNull } from 'drizzle-orm'
import {
  explainShort,
  shortMessage,
  taxRateLabel,
  yen,
  type DocumentDetail,
  type DocumentPayment,
  type DocumentTaxRate,
  type EntryLineView,
  type PaymentDefaults,
  type PaymentResult,
  type Yen,
} from '@kanean/shared'
import type { DataDb } from '../db/router.js'
import { documents, journalLines, subAccounts, taxCategories } from '../db/data/schema.js'
import { localToday, requireAccountIdByName as accountIdByName } from '../db/lookups.js'
import {
  deleteEntry,
  getEntry,
  reopenInvoices,
  unconfirmEntry,
  updateEntry,
} from '../journal/entries.js'
import { createManualEntry, type ManualEntryLineInput } from '../journal/manualEntry.js'
import { requireWithheldAccount } from '../journal/withheldAccount.js'
import { getOrCreateCounterpartySubAccount } from '../masters/subAccounts.js'
import { getDocument, paymentOrigin } from './documents.js'
import { bookedPayments } from './receivables.js'

/**
 * 請求書の売上計上と入金の仕訳（F-INV・accounting-spec §5）。税込経理。
 *
 * 計上（源泉なし）: 借)売掛金[総額] / 貸)売上高[総額]（税率別に売上行を分割・税区分付与）
 * 計上（源泉あり）: 借)売掛金[総額−源泉] 借)事業主貸(源泉所得税)[源泉] / 貸)売上高[総額]
 * 入金:            借)現金預金[入金額] 借)事業主貸(源泉所得税)[請求書で引いていない源泉] 借)支払手数料[差し引かれた手数料] / 貸)売掛金[請求額]
 *
 * 仕訳は source='invoice'・confirmed。源泉の基礎は源泉対象行の本体合計（消費税は別記＝本体に源泉）。
 * ⚠️ legalRisk:high — 売上計上時期・源泉率/基礎・消費税区分は税理士サインオフ対象（自動確定はしない方針だが
 *    確定計上自体は手入力売上と同様 confirmed。提出可否は別途専門家確認）。
 */

const AR = '売掛金'
const SALE = '売上高'
const DEPOSIT = '普通預金'
const FEE = '支払手数料'

/**
 * 取引先別の売掛金補助科目を解決（取引先ありは get-or-create、無指定は親科目へ直課＝null）。
 * 売掛金は取引先ごとに補助科目で内訳管理する（補助元帳・開始残高を顧客別に表現）。
 * 起票時に遅延作成し、開始残高経路と同一(勘定, 取引先)の補助科目に収束する（masters/subAccounts が一意性を担保）。
 */
function receivableSubAccountId(
  db: DataDb,
  arId: number,
  counterpartyId: number | null,
): number | null {
  return counterpartyId == null ? null : getOrCreateCounterpartySubAccount(db, arId, counterpartyId)
}

/** 税率に当たる売上の税区分。事業区分は請求書では決めない（年度の既定の区分で計算する）。 */
function saleCategoryId(db: DataDb, rate: DocumentTaxRate): number {
  const code = rate === null ? 'OUT' : `SALE_${rate}`
  const row = db
    .select({ id: taxCategories.id })
    .from(taxCategories)
    .where(eq(taxCategories.code, code))
    .get()
  if (!row) throw new Error(`税区分 ${code} が見つかりません`)
  return row.id
}

/** 仕訳の摘要。何の売上かが先に読めるようにし、番号を添える。 */
const describe = (doc: DocumentDetail, what: string): string =>
  `${what}${doc.docNo ? `（請求書 ${doc.docNo}）` : ''}`

export interface IssueInvoiceResult {
  entryId: number
  /** 売上総額（税込）。 */
  grossTotal: Yen
  /** 源泉徴収額。 */
  withholding: Yen
  /** 売掛金計上額（＝総額−源泉）。 */
  receivable: Yen
}

/** 請求書の売上を計上し、発行済みにする（confirmed・source='invoice'）。 */
export function issueInvoice(db: DataDb, documentId: number): IssueInvoiceResult {
  const doc = getDocument(db, documentId)
  if (doc.docType !== 'invoice') throw new Error('請求書だけが売上を計上できます')
  if (doc.journalEntryId != null) throw new Error('この請求書は発行済みです')
  if (doc.status === 'void') throw new Error('削除した請求書は発行できません')
  // 売上計上日＝取引日（請求日と区別。accounting-spec §5）。未設定なら請求日にする。
  const entryDate = doc.revenueRecognitionDate ?? doc.issueDate
  if (!entryDate) throw new Error('取引日（または請求日）が必要です')
  const { rates, total, withholdingTotal, receivable } = doc.totals
  if (total <= 0) throw new Error('請求する金額がありません')
  const minus = rates.find((r) => r.net < 0)
  if (minus) throw new Error(`値引きが、${taxRateLabel(minus.rate)}の金額を超えています`)

  const arId = accountIdByName(db, AR)
  const saleId = accountIdByName(db, SALE)
  const cp = doc.counterpartyId
  const lines: ManualEntryLineInput[] = [
    {
      side: 'debit',
      accountId: arId,
      subAccountId: receivableSubAccountId(db, arId, cp),
      amount: receivable,
      counterpartyId: cp,
    },
  ]
  if (withholdingTotal > 0)
    lines.push({
      side: 'debit',
      ...requireWithheldAccount(db),
      amount: withholdingTotal,
      counterpartyId: cp,
    })
  // 貸)売上高（税率別・税込総額・税区分と内税額を明示）。
  for (const { rate, net, tax } of [...rates].reverse()) {
    if (net > 0)
      lines.push({
        side: 'credit',
        accountId: saleId,
        amount: net + tax,
        counterpartyId: cp,
        taxCategoryId: saleCategoryId(db, rate),
        taxAmount: rate ? tax : null,
      })
  }

  const what = doc.subject ?? doc.lines.find((l) => l.description)?.description ?? '売上'
  const entryId = createManualEntry(db, {
    entryDate,
    description: describe(doc, what),
    source: 'invoice',
    status: 'confirmed',
    lines,
  })
  db.update(documents)
    .set({ journalEntryId: entryId, status: 'issued', updatedAt: new Date().toISOString() })
    .where(eq(documents.id, documentId))
    .run()
  return { entryId, grossTotal: total, withholding: withholdingTotal, receivable }
}

/** 入金を記録するときの初期値。口座は前回の入金と同じもの、はじめてなら取込を登録した口座にする。 */
export function paymentDefaults(
  db: DataDb,
  documentId: number,
  today = localToday(),
): PaymentDefaults {
  const doc = getDocument(db, documentId)
  const depositId = accountIdByName(db, DEPOSIT)
  const last = db
    .select({ accountId: journalLines.accountId, subAccountId: journalLines.subAccountId })
    .from(documents)
    .innerJoin(
      journalLines,
      and(eq(journalLines.entryId, documents.paymentEntryId), eq(journalLines.lineNo, 1)),
    )
    .where(isNotNull(documents.paymentEntryId))
    .orderBy(desc(documents.paymentEntryId))
    .get()
  const linked = db
    .select({ accountId: subAccounts.accountId, subAccountId: subAccounts.id })
    .from(subAccounts)
    .where(
      and(
        eq(subAccounts.accountId, depositId),
        isNotNull(subAccounts.importSourceType),
        eq(subAccounts.isActive, true),
      ),
    )
    .orderBy(asc(subAccounts.sortOrder), asc(subAccounts.id))
    .get()
  return {
    paymentDate: doc.dueDate && doc.dueDate < today ? null : today,
    amount: doc.totals.receivable,
    ...(last ?? linked ?? { accountId: depositId, subAccountId: null }),
    booked:
      bookedPayments(db, doc).map(({ entryId, date, description }) => ({
        entryId,
        date,
        description,
      }))[0] ?? null,
  }
}

/** 入金を待っている請求書。 */
function requireWaiting(db: DataDb, documentId: number): DocumentDetail {
  const doc = getDocument(db, documentId)
  if (doc.docType !== 'invoice' || doc.journalEntryId == null || doc.status !== 'issued')
    throw new Error('発行済みで入金待ちの請求書だけに、入金を記録できます')
  return doc
}

const collected = (db: DataDb, documentId: number, paymentEntryId: number): void => {
  db.update(documents)
    .set({ status: 'collected', paymentEntryId, updatedAt: new Date().toISOString() })
    .where(eq(documents.id, documentId))
    .run()
}

export interface CollectPaymentInput extends Partial<Omit<DocumentPayment, 'paymentDate'>> {
  documentId: number
  paymentDate: string
}

/** 請求書の入金を記録する。入金額・口座の指定が無ければ、請求額がそのまま普通預金に入ったものとする。 */
export function collectPayment(
  db: DataDb,
  input: CollectPaymentInput,
): PaymentResult & { entryId: number } {
  const doc = requireWaiting(db, input.documentId)
  const { receivable, withholdingTotal } = doc.totals
  const amount = yen(input.amount ?? receivable)
  if (amount <= 0) throw new Error('入金額を入れてください')
  if (amount > receivable)
    throw new Error(`入金額が請求額（${receivable.toLocaleString('ja-JP')}円）より多くなっています`)
  const short = explainShort(receivable, amount, withholdingTotal > 0)
  if (!short) throw new Error(shortMessage(receivable, amount))
  const { withholding, fee } = short

  const arId = accountIdByName(db, AR)
  const cp = doc.counterpartyId
  const lines: ManualEntryLineInput[] = [
    {
      side: 'debit',
      accountId: input.accountId ?? accountIdByName(db, DEPOSIT),
      subAccountId: input.subAccountId ?? null,
      amount,
      counterpartyId: cp,
    },
    // 計上したときと同じ、取引先別の補助科目を減らす。
    {
      side: 'credit',
      accountId: arId,
      subAccountId: receivableSubAccountId(db, arId, cp),
      amount: receivable,
      counterpartyId: cp,
    },
  ]
  if (withholding > 0)
    lines.push({
      side: 'debit',
      ...requireWithheldAccount(db),
      amount: withholding,
      counterpartyId: cp,
    })
  if (fee > 0) lines.push({ side: 'debit', accountId: accountIdByName(db, FEE), amount: fee })
  const description = describe(doc, `${doc.counterpartyName ?? doc.subject ?? ''} 入金`.trim())
  const entryId = createManualEntry(db, {
    entryDate: input.paymentDate,
    description,
    source: 'invoice',
    status: 'confirmed',
    lines,
  })
  collected(db, input.documentId, entryId)
  return { entryId, amount, withholding, fee, logId: null }
}

/** もう仕訳に入っている入金を、請求書と結び付ける。取引先を付けずに入れていれば、売掛金の補助科目をこの取引先にする。 */
export function linkPayment(db: DataDb, documentId: number, entryId: number): PaymentResult {
  const doc = requireWaiting(db, documentId)
  const found = bookedPayments(db, doc).find((p) => p.entryId === entryId)
  if (!found) throw new Error('この仕訳は、この請求書の入金として結び付けられません')
  const arId = accountIdByName(db, AR)
  const { receivable } = doc.totals
  return db.transaction(() => {
    const subAccountId = receivableSubAccountId(db, arId, doc.counterpartyId)
    let logId: number | null = null
    if (found.subAccountId !== subAccountId) {
      const { lines, ...entry } = getEntry(db, entryId)
      const isTheirs = (l: EntryLineView) =>
        l.accountId === arId &&
        l.side === 'credit' &&
        l.amount === receivable &&
        l.subAccountId === null
      logId = updateEntry(db, entryId, {
        ...entry,
        lines: lines.map((l) =>
          isTheirs(l) ? { ...l, subAccountId, counterpartyId: doc.counterpartyId } : l,
        ),
        note: `${doc.docNo ? `請求書 ${doc.docNo} の` : '請求書の'}入金にした`,
      })
    }
    collected(db, documentId, entryId)
    return { amount: receivable, withholding: yen(0), fee: yen(0), logId }
  })
}

/**
 * 入金の記録を取り消し、入金待ちに戻す。
 * ここで記録した入金は仕訳を消し、取り込んだ入金から充てたものは確認待ちに戻す。
 * 手で入れた仕訳と結び付けていたとき（と keepEntry）は、結び付きだけを外す。
 */
export function cancelPayment(db: DataDb, documentId: number, keepEntry = false): void {
  const { paymentEntryId } = getDocument(db, documentId)
  if (paymentEntryId == null) throw new Error('入金の記録がありません')
  const from = paymentOrigin(db, paymentEntryId)
  const note = '請求書の入金を取り消した'
  if (from === 'here') deleteEntry(db, paymentEntryId, note)
  else if (from === 'imported' && !keepEntry) unconfirmEntry(db, paymentEntryId, note)
  else reopenInvoices(db, paymentEntryId)
}
