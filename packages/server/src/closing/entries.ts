import type { ClosingEntriesState } from '@kanean/shared'
import { and, asc, eq } from 'drizzle-orm'
import { yen } from '@kanean/shared'
import type { Side } from '@kanean/core'
import type { DataDb, DataTx } from '../db/router.js'
import { removeEntries } from '../journal/audit.js'
import { journalEntries, journalLines } from '../db/data/schema.js'
import type { FiscalYearRow } from '../db/lookups.js'
import { isFiledElsewhere } from './checks.js'

/**
 * 決算の仕訳（減価償却・家事按分・棚卸・貸倒引当金・消費税の未払計上）の共通の入れ方。
 *
 * どれも「いまの帳簿から計算して、期末の日付で確定済みとして入れる」仕訳で、計算し直すたびに前の分と
 * 入れ替える。帳簿があとから変わると計算と食い違うので、入っている内容と比べて最新かどうかを言えるようにする。
 */
export type ClosingSource = 'depreciation' | 'proration' | 'stock' | 'allowance' | 'consumption_tax'

export const CLOSING_SOURCES = [
  'depreciation',
  'proration',
  'stock',
  'allowance',
  'consumption_tax',
] as const satisfies readonly ClosingSource[]
/** 人が打つのではなく、処理が作る仕訳。 */
export const GENERATED_SOURCES = [...CLOSING_SOURCES, 'retirement', 'sale', 'rollover'] as const

export interface ClosingEntry {
  /** 何から作ったか（資産・按分設定の id など）。source の中で重ならない。 */
  ref: string
  description: string
  lines: ClosingLine[]
}

export interface ClosingLine {
  side: Side
  accountId: number
  subAccountId?: number | null
  departmentId?: number | null
  taxCategoryId?: number | null
  taxAmount?: number | null
  amount: number
}

/** 帳簿に入っている決算の仕訳。 */
export function bookedClosingEntries(
  db: DataDb | DataTx,
  fiscalYearId: number,
  source: ClosingSource,
): ClosingEntry[] {
  const rows = db
    .select({
      id: journalEntries.id,
      ref: journalEntries.sourceRef,
      description: journalEntries.description,
      side: journalLines.side,
      accountId: journalLines.accountId,
      subAccountId: journalLines.subAccountId,
      departmentId: journalLines.departmentId,
      taxCategoryId: journalLines.taxCategoryId,
      amount: journalLines.amount,
    })
    .from(journalEntries)
    .innerJoin(journalLines, eq(journalLines.entryId, journalEntries.id))
    .where(and(eq(journalEntries.fiscalYearId, fiscalYearId), eq(journalEntries.source, source)))
    .orderBy(asc(journalEntries.id), asc(journalLines.lineNo))
    .all()
  const entries = new Map<number, ClosingEntry>()
  for (const { id, ref, description, side, ...line } of rows) {
    const entry = entries.get(id) ?? { ref: ref ?? '', description: description ?? '', lines: [] }
    entry.lines.push({ ...line, side: side as Side })
    entries.set(id, entry)
  }
  return [...entries.values()]
}

const signature = (entries: readonly ClosingEntry[]): string =>
  entries
    .map((e) =>
      [
        e.ref,
        ...e.lines
          .map((l) =>
            [
              l.side,
              l.accountId,
              l.subAccountId ?? '',
              l.departmentId ?? '',
              l.taxCategoryId ?? '',
              l.amount,
            ].join('/'),
          )
          .sort(),
      ].join(' '),
    )
    .sort()
    .join('\n')

/** 計算した仕訳と、帳簿に入っている仕訳を比べる。amountOf は仕訳から額を取り出す。 */
export function closingEntriesState(
  planned: readonly ClosingEntry[],
  booked: readonly ClosingEntry[],
  amountOf: (entry: ClosingEntry) => number,
): ClosingEntriesState {
  const total = (entries: readonly ClosingEntry[]) =>
    yen(entries.reduce((s, e) => s + amountOf(e), 0))
  return {
    count: planned.length,
    amount: total(planned),
    bookedAmount: booked.length === 0 ? null : total(booked),
    upToDate: signature(planned) === signature(booked),
  }
}

/** 科目の借方に入れた額（仕訳1件ぶん）。 */
export const debitTo =
  (accountId: number) =>
  (entry: ClosingEntry): number =>
    entry.lines
      .filter((l) => l.side === 'debit' && l.accountId === accountId)
      .reduce((s, l) => s + l.amount, 0)

/**
 * この年度の決算の仕訳を入れ替え、入れた仕訳の id を entries の順に返す。
 * 前の会計ソフトで申告した年度には、減価償却のほかは入れない（移した仕訳にもう入っているので、二重になる）。
 */
export function replaceClosingEntries(
  tx: DataTx,
  fiscalYear: FiscalYearRow,
  source: ClosingSource,
  entries: readonly ClosingEntry[],
): number[] {
  if (entries.length > 0 && source !== 'depreciation' && isFiledElsewhere(fiscalYear)) {
    throw new Error(
      `${fiscalYear.startDate.slice(0, 4)}年分は、前の会計ソフトで申告した年度です。決算の仕訳は、移した仕訳にもう入っています`,
    )
  }
  const old = tx
    .select({ id: journalEntries.id })
    .from(journalEntries)
    .where(and(eq(journalEntries.fiscalYearId, fiscalYear.id), eq(journalEntries.source, source)))
    .all()
    .map((e) => e.id)
  removeEntries(tx, old, '決算の仕訳を入れ直したため')
  return entries.map((entry) =>
    bookEntry(tx, { fiscalYearId: fiscalYear.id, date: fiscalYear.endDate, source }, entry),
  )
}

/** 計算して作った仕訳を1本、確定済みとして入れる。 */
export function bookEntry(
  tx: DataTx,
  { fiscalYearId, date, source }: { fiscalYearId: number; date: string; source: string },
  { ref, description, lines }: ClosingEntry,
): number {
  const now = new Date().toISOString()
  const { id } = tx
    .insert(journalEntries)
    .values({
      fiscalYearId,
      entryDate: date,
      description,
      source,
      sourceRef: ref,
      status: 'confirmed',
      createdAt: now,
      updatedAt: now,
    })
    .returning({ id: journalEntries.id })
    .all()[0]
  tx.insert(journalLines)
    .values(
      lines.map((l, i) => ({
        subAccountId: null,
        taxCategoryId: null,
        taxAmount: null,
        ...l,
        entryId: id,
        lineNo: i + 1,
      })),
    )
    .run()
  return id
}
