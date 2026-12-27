import { and, desc, eq, inArray } from 'drizzle-orm'
import {
  addDays,
  addMonths,
  daysBetween,
  dueOn,
  foodTaxRate,
  isReducedRate,
  monthsBetween,
  termBetween,
  type DocumentDetail,
  type DocumentPrefill,
  type DocumentType,
  type PaymentTerm,
} from '@kanean/shared'
import type { DataDb } from '../db/router.js'
import { counterparties, documents } from '../db/data/schema.js'
import { localToday } from '../db/lookups.js'
import { getBusinessSettings } from '../masters/businessSettings.js'
import { checkDocument } from './check.js'
import { getDocument } from './documents.js'
import { nextDocNo } from './numbering.js'

/** 前回の翌月の同じ日が、今日からこの日数までなら、その日付にする（月末締めを翌月の初めに作る、など）。 */
const NEAR_DAYS = 20

/** 前回の書類の続きとして作るときの日付。毎月の同じ日を保ち、間が空いていれば今日にする。 */
export function nextIssueDate(last: string, today: string): string {
  const earliest = addDays(today, -NEAR_DAYS)
  let months = 1
  while (addMonths(last, months) < earliest) months++
  const next = addMonths(last, months)
  return daysBetween(today, next) <= NEAR_DAYS ? next : today
}

const NEXT_MONTH_END: PaymentTerm = { month: 1, day: 31 }

function termOf(customer: typeof counterparties.$inferSelect | undefined): PaymentTerm | null {
  return customer?.paymentTermMonth && customer.paymentTermDay
    ? { month: Number(customer.paymentTermMonth), day: Number(customer.paymentTermDay) }
    : null
}

/** 前回の請求書での約束。 */
const termOfLast = (last: DocumentDetail | null): PaymentTerm | null =>
  last?.issueDate && last.dueDate && last.dueDate >= last.issueDate
    ? termBetween(last.issueDate, last.dueDate)
    : null

/** 「11月分」「2026年11月分」「11月度」「9・10月号」の月を、months か月先に進める。 */
export function shiftMonthNames(text: string, months: number): string {
  return text.replace(
    /(?:(\d{4})年)?((?:\d{1,2}月?[・、,〜~-])*\d{1,2})月(?=分|度|号)/g,
    (whole, year: string | undefined, names: string) => {
      const numbers = names.match(/\d+/g)!.map(Number)
      if (numbers.some((n) => n < 1 || n > 12)) return whole
      const moved = names.replace(/\d+/g, (n) => String(((Number(n) - 1 + months) % 12) + 1))
      return `${year ? `${Number(year) + Math.floor((numbers[0] - 1 + months) / 12)}年` : ''}${moved}月`
    },
  )
}

export interface PrefillOptions {
  /** もとにする書類。同じ種類なら次の1枚を、違う種類なら（見積書→請求書など）その内容で作る。 */
  fromId?: number | null
  /** もとにする書類を指定しないとき、この取引先に出した前回の書類を写す。 */
  counterpartyId?: number | null
  /** 前回の続きの日付。決まっていなければ、前回の日付と今日から決める。 */
  issueDate?: string
}

/**
 * 新しい書類の下書き。番号・日付・支払期限・振込先を埋めておく。
 * 前回の書類を写すときは「11月分」のような月も進めるので、毎月の請求は確かめて発行するだけになる。
 */
export function prefillDocument(
  db: DataDb,
  docType: DocumentType,
  { fromId, counterpartyId, issueDate: fixedDate }: PrefillOptions = {},
  today = localToday(),
): DocumentPrefill {
  const source =
    fromId != null
      ? getDocument(db, fromId)
      : counterpartyId != null
        ? lastDocument(db, docType, counterpartyId)
        : null
  const converting = source !== null && source.docType !== docType
  const last = converting ? null : source
  const customerId = counterpartyId ?? source?.counterpartyId ?? null
  const customer =
    customerId == null
      ? undefined
      : db.select().from(counterparties).where(eq(counterparties.id, customerId)).get()

  const issueDate =
    fixedDate ??
    (docType === 'receipt'
      ? (source?.paymentDate ?? today)
      : last?.issueDate
        ? nextIssueDate(last.issueDate, today)
        : today)
  const months = last?.issueDate ? monthsBetween(last.issueDate, issueDate) : 0
  const moved = (text: string | null | undefined): string | null =>
    text ? shiftMonthNames(text, months) : null
  // 飲食料品の税率が変わる日をまたいだら、軽減税率の行をその日の税率にする。
  const rateOn = (rate: number | null): number | null =>
    isReducedRate(rate) && foodTaxRate(source?.issueDate ?? issueDate) !== foodTaxRate(issueDate)
      ? foodTaxRate(issueDate)
      : rate

  const term = termOf(customer) ?? termOfLast(last) ?? NEXT_MONTH_END
  const dueDate =
    docType === 'invoice'
      ? dueOn(issueDate, term)
      : docType === 'quote'
        ? addMonths(issueDate, 1)
        : null
  // 納品書から作る請求書は、納品した日に売上を立てる。
  const deliveredOn = converting && source.docType === 'delivery' ? source.issueDate : null
  const document = {
    docType,
    docNo: nextDocNo(db, docType, issueDate),
    counterpartyId: customerId,
    honorific: source?.honorific ?? customer?.honorific ?? '御中',
    subject: moved(source?.subject),
    issueDate,
    dueDate,
    revenueRecognitionDate:
      docType === 'invoice' || docType === 'delivery' ? (deliveredOn ?? issueDate) : null,
    paymentInfo: docType === 'invoice' ? getBusinessSettings(db).bankAccount : null,
    remarks: last?.remarks ?? null,
    memo: null,
    convertedFromId: converting ? source.id : null,
    lines: source
      ? source.lines.map(
          ({
            itemId,
            description,
            deliveryDate,
            unitPrice,
            quantity,
            unit,
            amount,
            taxRate,
            withholding,
            deliveryDocNo,
          }) => ({
            itemId,
            description: moved(description),
            deliveryDate: last ? null : deliveryDate,
            unitPrice,
            quantity,
            unit,
            amount,
            taxRate: rateOn(taxRate),
            withholding,
            deliveryDocNo: last ? null : deliveryDocNo,
          }),
        )
      : [
          {
            description: null,
            quantity: 1,
            unit: null,
            unitPrice: null,
            taxRate: 10,
            withholding: false,
          },
        ],
  }
  return {
    document,
    copiedFrom: last && { id: last.id, docNo: last.docNo, issueDate: last.issueDate },
    check: checkDocument(db, document),
  }
}

/** 取引先に出した、同じ種類の前回の書類。 */
function lastDocument(
  db: DataDb,
  docType: DocumentType,
  counterpartyId: number,
): DocumentDetail | null {
  const row = db
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        eq(documents.docType, docType),
        eq(documents.counterpartyId, counterpartyId),
        inArray(documents.status, ['issued', 'collected']),
      ),
    )
    .orderBy(desc(documents.issueDate), desc(documents.id))
    .get()
  return row ? getDocument(db, row.id) : null
}
