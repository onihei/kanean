import { and, asc, eq, isNotNull } from 'drizzle-orm'
import {
  counterparties,
  documents,
  journalEntries,
  journalLines,
  openingBalances,
  subAccounts,
} from '../db/data/schema.js'
import { findAccountIdByName, openFiscalYears } from '../db/lookups.js'
import type { DataDb } from '../db/router.js'
import type { Payer } from './payers.js'

export const RECEIVABLE = '売掛金'

/**
 * 入金を待っている売掛金（取引先の補助科目ごと）。入金が、もう入れた売上の回収か、まだ入れていない売上かを見分けるのに使う。
 * 発行した請求書の分は、請求書の入金として当てるので数えない（documents/receivables.ts）。
 */
export interface OpenReceivables {
  accountId: number | null
  /** その取引先の売掛金を入れる補助科目。取引先で分けていなければ null（補助科目なし）。 */
  subOf: (counterpartyId: number) => number | null
  /** その補助科目の取引先。 */
  payerOf: (subAccountId: number | null) => Payer | null
  /** その日に、入金を待っている売掛金のある取引先。 */
  waiting: (date: string) => { payer: Payer; subAccountId: number; due: number[] }[]
  /**
   * その日までに立てた売掛金のうち、まだ入金されていない額（古い売上から順）。入金は古い売上から消えたものとみる。
   * withInvoices なら、発行した請求書の分も入れる。
   */
  due: (date: string, subAccountId: number | null, withInvoices?: boolean) => number[]
  /** 確認待ちの入金に当てた分を減らす。古い入金から順に使う。 */
  take: (date: string, subAccountId: number | null, amount: number) => void
}

interface Pile {
  opening: number
  debits: { date: string; amount: number }[]
  /** 入金待ちの請求書の分。 */
  invoiced: { date: string; amount: number }[]
  /** 入金などで減った額。どの売上の分かは決まっていないので、日付によらず引く。 */
  settled: number
}

export function openReceivables(db: DataDb): OpenReceivables {
  const accountId = findAccountIdByName(db, RECEIVABLE)
  if (accountId === null)
    return {
      accountId,
      subOf: () => null,
      payerOf: () => null,
      waiting: () => [],
      due: () => [],
      take: () => {},
    }
  const customers = db
    .select({ subAccountId: subAccounts.id, id: counterparties.id, name: counterparties.name })
    .from(subAccounts)
    .innerJoin(counterparties, eq(subAccounts.counterpartyId, counterparties.id))
    .where(eq(subAccounts.accountId, accountId))
    .all()
  const subs = new Map(customers.map((c) => [c.id, c.subAccountId]))
  const payers = new Map<number | null, Payer>(
    customers.map(({ subAccountId, id, name }) => [subAccountId, { id, name }]),
  )
  const subOf = (counterpartyId: number) => subs.get(counterpartyId) ?? null
  const invoices = db
    .select({
      entryId: journalEntries.id,
      date: journalEntries.entryDate,
      counterpartyId: documents.counterpartyId,
      total: documents.total,
      withheld: documents.withholdingTotal,
    })
    .from(documents)
    .innerJoin(journalEntries, eq(documents.journalEntryId, journalEntries.id))
    .where(
      and(
        eq(documents.docType, 'invoice'),
        eq(documents.status, 'issued'),
        isNotNull(documents.journalEntryId),
      ),
    )
    .all()
  const invoiced = new Set(invoices.map((i) => i.entryId))

  const years = openFiscalYears(db).map((year) => {
    const piles = new Map<number | null, Pile>()
    const pileOf = (sub: number | null) =>
      piles.get(sub) ??
      piles.set(sub, { opening: 0, debits: [], invoiced: [], settled: 0 }).get(sub)!
    for (const o of db
      .select()
      .from(openingBalances)
      .where(
        and(eq(openingBalances.fiscalYearId, year.id), eq(openingBalances.accountId, accountId)),
      )
      .all()) {
      pileOf(o.subAccountId).opening += o.side === 'debit' ? o.amount : -o.amount
    }
    for (const i of invoices) {
      if (i.date >= year.startDate) continue
      const amount = (i.total ?? 0) - (i.withheld ?? 0)
      const pile = pileOf(i.counterpartyId === null ? null : subOf(i.counterpartyId))
      pile.opening -= amount
      pile.invoiced.push({ date: i.date, amount })
    }
    const lines = db
      .select({
        entryId: journalEntries.id,
        date: journalEntries.entryDate,
        sub: journalLines.subAccountId,
        side: journalLines.side,
        amount: journalLines.amount,
      })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
      .where(
        and(
          eq(journalEntries.fiscalYearId, year.id),
          eq(journalEntries.status, 'confirmed'),
          eq(journalLines.accountId, accountId),
        ),
      )
      .orderBy(asc(journalEntries.entryDate), asc(journalEntries.id))
      .all()
    for (const l of lines) {
      const pile = pileOf(l.sub)
      if (l.side === 'credit') pile.settled += l.amount
      else
        (invoiced.has(l.entryId) ? pile.invoiced : pile.debits).push({
          date: l.date,
          amount: l.amount,
        })
    }
    return { year, piles, pileOf }
  })
  const yearOf = (date: string) =>
    years.find(({ year }) => date >= year.startDate && date <= year.endDate)
  const due: OpenReceivables['due'] = (date, sub, withInvoices = false) => {
    const pile = yearOf(date)?.piles.get(sub)
    if (!pile) return []
    const sold = [
      { date: '', amount: Math.max(0, pile.opening) },
      ...pile.debits,
      ...(withInvoices ? pile.invoiced : []),
    ]
    let paid = pile.settled + Math.max(0, -pile.opening)
    return sold.flatMap((s) => {
      if (s.date > date) return []
      const settled = Math.min(paid, s.amount)
      paid -= settled
      return s.amount > settled ? [s.amount - settled] : []
    })
  }
  return {
    accountId,
    subOf,
    payerOf: (sub) => payers.get(sub) ?? null,
    waiting: (date) =>
      customers
        .map(({ subAccountId, id, name }) => ({
          payer: { id, name },
          subAccountId,
          due: due(date, subAccountId),
        }))
        .filter((w) => w.due.length > 0),
    due,
    take(date, sub, amount) {
      const year = yearOf(date)
      if (!year) return
      // あとの年度の開始残高にも入っている売掛金なので、そちらからも減らす。
      for (const y of years)
        if (y.year.startDate >= year.year.startDate) y.pileOf(sub).settled += amount
    },
  }
}
