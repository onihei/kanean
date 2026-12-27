import {
  attributeWithholding,
  type ReceivableMove,
  type WithheldEntry,
  type WithholdingYear,
} from '@kanean/core'
import {
  addDays,
  explainWithheld,
  yen,
  type EntryLineView,
  type ExpectedWithholding,
  type IncomeDetailRow,
  type UnmarkedWithholding,
  type Yen,
} from '@kanean/shared'
import { and, asc, eq, inArray, isNotNull, isNull, ne, or, sum } from 'drizzle-orm'
import {
  counterparties,
  documents,
  fiscalYears,
  journalEntries,
  journalLines,
  openingBalances,
  subAccounts,
} from '../db/data/schema.js'
import { findAccountIdByName, requireFiscalYear, requireOpenYearId } from '../db/lookups.js'
import type { DataDb } from '../db/router.js'
import { getEntry, updateEntry } from '../journal/entries.js'
import { RECEIVABLE } from '../journal/openReceivables.js'
import {
  findWithheldAccount,
  requireWithheldAccount,
  type WithheldAccount,
} from '../journal/withheldAccount.js'
import { counterpartyAddress } from '../masters/counterparties.js'
import { accountMetaById } from '../reports/base.js'

/**
 * 帳簿の源泉所得税（事業主貸 ／ 源泉所得税）から、申告で差し引く額と、第二表の所得の内訳を作る。
 * どの年の売上の分かは core の {@link attributeWithholding} が決める。
 */
export interface WithheldTax {
  /** この年の申告で差し引く額（rows の合計）。 */
  total: Yen
  rows: IncomeDetailRow[]
  prior: Yen
  later: Yen
  unpaid: Yen
  expected: ExpectedWithholding[]
}

/** その区分の科目。 */
const accountsIn = (db: DataDb, section: '売上' | '経費'): number[] =>
  [...accountMetaById(db).values()].flatMap((a) => (a.section === section ? a.accountId : []))

export function withheldTax(db: DataDb, fiscalYearId: number): WithheldTax {
  const fy = requireFiscalYear(db, fiscalYearId)
  const receivableId = findAccountIdByName(db, RECEIVABLE)
  const withheld = findWithheldAccount(db)
  const none = yen(0)
  if (!withheld || receivableId === null)
    return { total: none, rows: [], prior: none, later: none, unpaid: none, expected: [] }

  const next = db
    .select({ id: fiscalYears.id })
    .from(fiscalYears)
    .where(eq(fiscalYears.startDate, addDays(fy.endDate, 1)))
    .get()
  const result = attributeWithholding({
    opening: openingReceivables(db, fiscalYearId, receivableId),
    year: yearOf(db, fiscalYearId, receivableId, withheld),
    next: next ? yearOf(db, next.id, receivableId, withheld) : null,
    links: db
      .select({ paymentId: documents.paymentEntryId, saleId: documents.journalEntryId })
      .from(documents)
      .where(and(isNotNull(documents.paymentEntryId), isNotNull(documents.journalEntryId)))
      .all() as { paymentId: number; saleId: number }[],
  })

  const payers = new Map(
    db
      .select()
      .from(counterparties)
      .all()
      .map((c) => [c.id, c]),
  )
  const waiting = new Map(
    db
      .select({
        id: journalEntries.id,
        date: journalEntries.entryDate,
        source: journalEntries.source,
      })
      .from(journalEntries)
      .where(
        inArray(
          journalEntries.id,
          result.expected.map((e) => e.entryId),
        ),
      )
      .all()
      .map((e) => [e.id, e]),
  )
  return {
    total: yen(
      Math.max(
        0,
        result.rows.reduce((sum, r) => sum + r.withholding, 0),
      ),
    ),
    rows: result.rows.map(({ payer, revenue, withholding }) => ({
      counterpartyId: payer,
      payerName: (payer !== null && payers.get(payer)?.name) || null,
      payerAddress: payer === null ? null : counterpartyAddress(payers.get(payer)),
      revenue,
      withholding,
    })),
    prior: result.prior,
    later: result.later,
    unpaid: result.unpaid,
    expected: result.expected.map(({ entryId, payer, receivable, withholding }) => ({
      entryId,
      date: waiting.get(entryId)!.date,
      payerName: payers.get(payer)?.name ?? '',
      receivable,
      withholding,
      invoiced: waiting.get(entryId)!.source === 'invoice',
    })),
  }
}

/** 売掛金の開始残高（補助科目ごと）。 */
function openingReceivables(
  db: DataDb,
  fiscalYearId: number,
  accountId: number,
): Map<number | null, number> {
  const opening = new Map<number | null, number>()
  const rows = db
    .select()
    .from(openingBalances)
    .where(
      and(eq(openingBalances.fiscalYearId, fiscalYearId), eq(openingBalances.accountId, accountId)),
    )
    .all()
  for (const { subAccountId, side, amount } of rows)
    opening.set(
      subAccountId,
      (opening.get(subAccountId) ?? 0) + (side === 'debit' ? amount : -amount),
    )
  return opening
}

/** 1年分の、売掛金の動きと、源泉所得税のある仕訳。 */
function yearOf(
  db: DataDb,
  fiscalYearId: number,
  receivableId: number,
  withheld: WithheldAccount,
): WithholdingYear {
  const inYear = and(
    eq(journalEntries.fiscalYearId, fiscalYearId),
    eq(journalEntries.status, 'confirmed'),
  )
  const isWithheld = and(
    eq(journalLines.accountId, withheld.accountId),
    eq(journalLines.subAccountId, withheld.subAccountId),
  )
  const lines = db
    .select({
      entryId: journalLines.entryId,
      accountId: journalLines.accountId,
      key: journalLines.subAccountId,
      side: journalLines.side,
      amount: journalLines.amount,
      onLine: journalLines.counterpartyId,
      onSub: subAccounts.counterpartyId,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
    .leftJoin(subAccounts, eq(journalLines.subAccountId, subAccounts.id))
    .where(and(inYear, or(eq(journalLines.accountId, receivableId), isWithheld)))
    .orderBy(asc(journalEntries.entryDate), asc(journalEntries.id), asc(journalLines.lineNo))
    .all()
  const receivables: ReceivableMove[] = []
  const entries = new Map<number, WithheldEntry>()
  /** 源泉所得税の行に支払者が無ければ、売上の行、売掛金の行の順に見る。 */
  const payers = new Map<number, number>()
  for (const l of lines) {
    const payer = l.onLine ?? l.onSub
    const side = l.side as 'debit' | 'credit'
    if (l.accountId === receivableId) {
      receivables.push({ entryId: l.entryId, key: l.key, payer, side, amount: l.amount })
      if (payer !== null && !payers.has(l.entryId)) payers.set(l.entryId, payer)
      continue
    }
    const entry =
      entries.get(l.entryId) ??
      entries
        .set(l.entryId, { entryId: l.entryId, payer: null, withheld: 0, sales: 0 })
        .get(l.entryId)!
    entry.withheld += side === 'debit' ? l.amount : -l.amount
    entry.payer ??= payer
  }
  if (entries.size === 0) return { receivables, withheld: [] }

  const cutEntries = db
    .select({ id: journalLines.entryId })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
    .where(and(inYear, isWithheld))
  const sales = db
    .select({
      entryId: journalLines.entryId,
      side: journalLines.side,
      amount: journalLines.amount,
      payer: journalLines.counterpartyId,
    })
    .from(journalLines)
    .where(
      and(
        inArray(journalLines.accountId, accountsIn(db, '売上')),
        inArray(journalLines.entryId, cutEntries),
      ),
    )
    .all()
  for (const { entryId, side, amount, payer } of sales) {
    const entry = entries.get(entryId)!
    entry.sales += side === 'credit' ? amount : -amount
    entry.payer ??= payer
  }
  for (const entry of entries.values()) entry.payer ??= payers.get(entry.entryId) ?? null
  return { receivables, withheld: [...entries.values()] }
}

/**
 * 入金を待っている売上の仕訳に、引かれるはずの源泉徴収を入れる（売掛金を、受け取る額に直す）。
 * 入金より先に申告するときに使う。戻り値は変更の記録の id。
 */
export function markExpectedWithholding(db: DataDb, fiscalYearId: number): number[] {
  requireOpenYearId(db, fiscalYearId)
  const receivableId = findAccountIdByName(db, RECEIVABLE)
  const account = requireWithheldAccount(db)
  return db.transaction(() =>
    withheldTax(db, fiscalYearId)
      .expected.filter((e) => !e.invoiced)
      .map(({ entryId, receivable, withholding }) => {
        const { lines, ...entry } = getEntry(db, entryId)
        const isDue = (l: EntryLineView) =>
          l.accountId === receivableId && l.side === 'debit' && l.amount === receivable
        const at = lines.findIndex(isDue)
        if (at < 0) throw new Error('売上の仕訳が変わっています。画面を開き直してください')
        const { counterpartyId, departmentId } = lines[at]
        const marked = {
          side: 'debit' as const,
          ...account,
          amount: withholding,
          counterpartyId,
          departmentId,
        }
        return updateEntry(db, entryId, {
          ...entry,
          lines: [
            ...lines.map((l, i) => (i === at ? { ...l, amount: receivable - withholding } : l)),
            marked,
          ],
          note: '入金のときに引かれる源泉徴収を入れた',
        })
      }),
  )
}

/** 売上や売掛金の入金と同じ仕訳にあり、額が源泉徴収の計算と合うのに、源泉所得税になっていない行（科目ごと）。 */
export function unmarkedWithholding(db: DataDb, fiscalYearId: number): UnmarkedWithholding[] {
  const withheld = findWithheldAccount(db)
  const receivableId = findAccountIdByName(db, RECEIVABLE)
  if (!withheld || receivableId === null) return []
  const inYear = and(
    eq(journalEntries.fiscalYearId, fiscalYearId),
    eq(journalEntries.status, 'confirmed'),
  )
  const earned = and(
    inYear,
    eq(journalLines.side, 'credit'),
    inArray(journalLines.accountId, [receivableId, ...accountsIn(db, '売上')]),
  )
  const suspects = db
    .select({
      entryId: journalLines.entryId,
      accountId: journalLines.accountId,
      subAccountId: journalLines.subAccountId,
      amount: journalLines.amount,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
    .where(
      and(
        inYear,
        eq(journalLines.side, 'debit'),
        or(
          inArray(journalLines.accountId, accountsIn(db, '経費')),
          and(
            eq(journalLines.accountId, withheld.accountId),
            or(
              isNull(journalLines.subAccountId),
              ne(journalLines.subAccountId, withheld.subAccountId),
            ),
          ),
        ),
        inArray(
          journalLines.entryId,
          db
            .select({ id: journalLines.entryId })
            .from(journalLines)
            .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
            .where(earned),
        ),
      ),
    )
    .orderBy(asc(journalEntries.entryDate), asc(journalEntries.id))
    .all()
  if (suspects.length === 0) return []

  const grossOf = new Map(
    db
      .select({ entryId: journalLines.entryId, gross: sum(journalLines.amount).mapWith(Number) })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
      .where(earned)
      .groupBy(journalLines.entryId)
      .all()
      .map((e) => [e.entryId, e.gross]),
  )
  const found = new Map<string, UnmarkedWithholding>()
  for (const { entryId, accountId, subAccountId, amount } of suspects) {
    const gross = grossOf.get(entryId)!
    if (explainWithheld(yen(gross), yen(gross - amount))?.fee !== 0) continue
    const key = `${accountId}/${subAccountId}`
    const group =
      found.get(key) ??
      found.set(key, { accountId, subAccountId, entryIds: [], amount: yen(0) }).get(key)!
    group.entryIds.push(entryId)
    group.amount = yen(group.amount + amount)
  }
  return [...found.values()]
}
