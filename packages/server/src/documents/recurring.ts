import {
  addDays,
  addMonths,
  monthsBetween,
  type DocumentPrefill,
  type DocumentView,
  type DueInvoice,
} from '@kanean/shared'
import type { DataDb } from '../db/router.js'
import { localToday } from '../db/lookups.js'
import { createDocument, listDocuments } from './documents.js'
import { prefillDocument } from './prefill.js'

/** 次の請求日の、この日数前から知らせる。 */
const LEAD_DAYS = 7
/** 次の請求日をこの日数過ぎても作っていなければ、もう続いていないものとして知らせるのをやめる。 */
const GIVE_UP_DAYS = 45

type Dated = DocumentView & { issueDate: string }

/** 「保守 11月分」と「保守 12月分」を、同じ請求の続きと見るための名前。 */
const seriesName = (subject: string | null): string =>
  (subject ?? '').normalize('NFKC').replace(/[\d\s年月・、,〜~-]+/g, '')

/**
 * 続けて出している請求の間隔（月）。新しい順の請求日から読む。
 * 2か月続けて出しているか、同じ間隔が2回続いていれば、決まった請求と見る。1度きりの仕事は null。
 */
export function billingInterval(dates: readonly string[]): number | null {
  const [last, previous, before] = dates.filter(
    (d, i) => i === 0 || monthsBetween(d, dates[i - 1]) > 0,
  )
  if (!previous) return null
  const interval = monthsBetween(previous, last)
  const regular =
    interval === 1 ||
    (before !== undefined && interval <= 12 && monthsBetween(before, previous) === interval)
  return regular ? interval : null
}

/** いつもの間隔で請求している相手の、次の請求書。前回の請求書の id と、その続きの下書き。 */
function upcoming(db: DataDb, today: string): { last: Dated; next: DocumentPrefill }[] {
  const docs = listDocuments(db, { docType: 'invoice' }).filter(
    (d): d is Dated => d.counterpartyId !== null && d.issueDate !== null,
  )
  const keyOf = (d: Dated): string => `${d.counterpartyId}/${seriesName(d.subject)}`
  const series = new Map<string, Dated[]>()
  for (const d of docs) series.set(keyOf(d), [...(series.get(keyOf(d)) ?? []), d])
  // 件名を書き換えて出しただけの請求書を、まだ出していないと言わない。
  const renamed = (last: Dated): boolean =>
    docs.some(
      (d) =>
        d.counterpartyId === last.counterpartyId &&
        d.issueDate > last.issueDate &&
        d.total === last.total &&
        series.get(keyOf(d))!.length === 1,
    )

  return [...series.values()].flatMap((all) => {
    const [last] = all
    const interval = billingInterval(all.map((d) => d.issueDate))
    if (interval === null || last.status === 'draft' || renamed(last)) return []
    const issueDate = addMonths(last.issueDate, interval)
    if (issueDate > addDays(today, LEAD_DAYS) || issueDate < addDays(today, -GIVE_UP_DAYS))
      return []
    return [{ last, next: prefillDocument(db, 'invoice', { fromId: last.id, issueDate }, today) }]
  })
}

/** いつもの請求のうち、まだ作っていないもの。 */
export const dueInvoices = (db: DataDb, today = localToday()): DueInvoice[] =>
  upcoming(db, today)
    .map(({ last, next: { document, check } }) => ({
      fromId: last.id,
      counterpartyName: last.counterpartyName ?? '',
      subject: document.subject ?? null,
      issueDate: document.issueDate!,
      amount: check.totals.receivable,
    }))
    .sort((a, b) => a.issueDate.localeCompare(b.issueDate) || a.fromId - b.fromId)

/** そのうち選んだものの下書きを作る。もう作ってあるものは作らない。 */
export const continueInvoices = (
  db: DataDb,
  fromIds: readonly number[],
  today = localToday(),
): number[] =>
  db.transaction(() =>
    upcoming(db, today)
      .filter(({ last }) => fromIds.includes(last.id))
      .sort((a, b) => fromIds.indexOf(a.last.id) - fromIds.indexOf(b.last.id))
      // 番号は、作るたびに次へ進む。
      .map(({ last, next }) =>
        createDocument(
          db,
          prefillDocument(
            db,
            'invoice',
            { fromId: last.id, issueDate: next.document.issueDate! },
            today,
          ).document,
        ),
      ),
  )
