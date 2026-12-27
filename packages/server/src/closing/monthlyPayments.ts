import { yen, type MissingPayment } from '@kanean/shared'
import { and, eq, gte, notInArray } from 'drizzle-orm'
import type { DataDb } from '../db/router.js'
import { counterparties, journalEntries, journalLines } from '../db/data/schema.js'
import { localToday, type FiscalYearRow } from '../db/lookups.js'
import { foldBankText } from '../journal/bankText.js'
import { accountMetaById } from '../reports/base.js'
import { GENERATED_SOURCES } from './entries.js'

/** 家賃や回線のように毎月あるとみるのに、続いていてほしい月。 */
const EVERY = [9, 10, 11]

/** 「家賃 11月分」と「家賃 12月分」を同じ支払いとみる。 */
const wordsOf = (description: string | null): string =>
  foldBankText(description ?? '').replace(/\d+(?:年|月分?)?/g, '')

/**
 * 9〜11月に毎月あって、12月に無い経費。年末の引き落としの取り込み忘れと、年明けに払う分（未払金）に気づくためのもの。
 * 12月の分がこれから入ることもあるので、年が明けるまでは出さない。確認待ちの仕訳も、あるものとして数える。
 */
export function missingPayments(
  db: DataDb,
  year: FiscalYearRow,
  now = new Date(),
): MissingPayment[] {
  if (localToday(now) <= year.endDate) return []
  const meta = accountMetaById(db)
  const names = new Map(
    db
      .select({ id: counterparties.id, name: counterparties.name })
      .from(counterparties)
      .all()
      .map((c) => [c.id, c.name]),
  )
  const debits = db
    .select({
      date: journalEntries.entryDate,
      status: journalEntries.status,
      description: journalEntries.description,
      accountId: journalLines.accountId,
      counterpartyId: journalLines.counterpartyId,
      amount: journalLines.amount,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
    .where(
      and(
        eq(journalEntries.fiscalYearId, year.id),
        gte(journalEntries.entryDate, `${year.startDate.slice(0, 4)}-0${EVERY[0]}-01`),
        eq(journalLines.side, 'debit'),
        notInArray(journalEntries.source, [...GENERATED_SOURCES]),
      ),
    )
    .orderBy(journalEntries.entryDate)
    .all()
    .map((r) => ({
      ...r,
      month: Number(r.date.slice(5, 7)),
      text: wordsOf(r.description),
      words: `${r.accountId}/${wordsOf(r.description)}`,
    }))
  const rows = debits.filter((r) => meta.get(r.accountId)?.section === '経費')
  type Row = (typeof rows)[number]
  const payments = new Map<string, Row[]>()
  const add = (key: string, row: Row) =>
    (payments.get(key) ?? payments.set(key, []).get(key)!).push(row)
  // 取り込んだ明細には取引先が付かないので、付いている月と同じ摘要なら、その取引先への支払いとみる。
  const partnersOf = new Map<string, Set<string>>()
  for (const row of rows) {
    if (row.counterpartyId === null) continue
    const key = `${row.accountId}/#${row.counterpartyId}`
    add(key, row)
    partnersOf.set(row.words, (partnersOf.get(row.words) ?? new Set()).add(key))
  }
  for (const row of rows) {
    if (row.counterpartyId !== null || row.text === '') continue
    for (const key of partnersOf.get(row.words) ?? [row.words]) add(key, row)
  }
  // 摘要の書き方が変わっても、12月に同じ科目で同じ額があれば、その支払いとみる（家賃など）。
  const december = new Set(
    rows.filter((r) => r.month === 12).map((r) => `${r.accountId}/${r.amount}`),
  )
  // 確認待ちでは、科目がまだ決まっていないことがある。
  const undecided = new Set(
    debits
      .filter((r) => r.month === 12 && r.status === 'draft' && r.text !== '')
      .map((r) => r.text),
  )
  return [...payments.values()]
    .filter((paid) => !paid.some((r) => undecided.has(r.text)))
    .map((paid) => ({
      months: new Set(paid.map((r) => r.month)),
      last: paid.reduce((a, b) => (b.date >= a.date ? b : a)),
    }))
    .filter(
      ({ months, last }) =>
        EVERY.every((m) => months.has(m)) &&
        !months.has(12) &&
        !december.has(`${last.accountId}/${last.amount}`),
    )
    .map(({ last }) => {
      const who = last.counterpartyId === null ? last.description : names.get(last.counterpartyId)
      return {
        accountId: last.accountId,
        name: `${meta.get(last.accountId)!.accountName}${who ? `（${who}）` : ''}`,
        amount: yen(last.amount),
      }
    })
    .sort((a, b) => b.amount - a.amount)
}
