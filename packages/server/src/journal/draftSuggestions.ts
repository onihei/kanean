import type { DraftSuggestion, DraftView } from '@kanean/shared'
import { and, eq, gte, inArray, lte } from 'drizzle-orm'
import type { DataDb } from '../db/router.js'
import { journalEntries, journalLines, rawTransactions, subAccounts } from '../db/data/schema.js'
import { invoiceSuggestions } from '../documents/receivables.js'
import { listTransferCandidates } from '../import/settlement.js'
import { unlinkedCards } from './cardPayments.js'
import { payersOf } from './payers.js'
import { splitSuggestions } from './split.js'

/** 手入力の日付と明細の日付のずれとして見込む日数。 */
const MAX_DAYS = 3

const shiftDays = (date: string, days: number): string =>
  new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10)
const daysApart = (a: string, b: string): number =>
  Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000

/** 取込明細から起こした下書きと、その1行目（取り込んだ口座）。口座間の振替としてまとめた下書きは除く。 */
const imported = (drafts: readonly DraftView[]) =>
  drafts
    .filter((d) => d.rawId != null && d.source !== 'transfer' && d.lines.length > 0)
    .map((d) => ({ ...d, own: d.lines[0] }))

/**
 * 同じ口座・同じ向き・同じ額の仕訳が、その口座の取込とは別に記帳してあるか（手入力、相手口座の明細から確定した振替など）。
 * 1件の仕訳は1件の明細にしか当てない。同じ口座から取り込んだ仕訳は、額が同じでも別の取引なので数えない。
 */
function recordedElsewhere(db: DataDb, drafts: readonly DraftView[]): Map<number, DraftSuggestion> {
  const targets = imported(drafts).sort(
    (a, b) => a.entryDate.localeCompare(b.entryDate) || a.id - b.id,
  )
  const found = new Map<number, DraftSuggestion>()
  if (targets.length === 0) return found

  const refOf = new Map(
    db
      .select({ id: subAccounts.id, ref: subAccounts.linkedAccountRef })
      .from(subAccounts)
      .all()
      .map((s) => [s.id, s.ref]),
  )
  const rows = db
    .select({
      entryId: journalEntries.id,
      date: journalEntries.entryDate,
      description: journalEntries.description,
      accountId: journalLines.accountId,
      subAccountId: journalLines.subAccountId,
      side: journalLines.side,
      amount: journalLines.amount,
      importedFrom: rawTransactions.accountRef,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
    .leftJoin(rawTransactions, eq(rawTransactions.journalEntryId, journalEntries.id))
    .where(
      and(
        inArray(journalLines.accountId, [...new Set(targets.map((d) => d.own.accountId))]),
        eq(journalEntries.status, 'confirmed'),
        gte(journalEntries.entryDate, shiftDays(targets[0].entryDate, -MAX_DAYS)),
        lte(journalEntries.entryDate, shiftDays(targets[targets.length - 1].entryDate, MAX_DAYS)),
      ),
    )
    .all()
  // 振替でまとめた仕訳は両方の口座の明細につながる。どちらかの明細から来ていれば、その口座では「別に記帳」ではない。
  const importedFrom = new Map<number, Set<string>>()
  for (const r of rows)
    if (r.importedFrom)
      importedFrom.set(r.entryId, (importedFrom.get(r.entryId) ?? new Set()).add(r.importedFrom))

  const keyOf = (l: { accountId: number; side: string; amount: number }) =>
    `${l.accountId}:${l.side}:${l.amount}`
  const byAmount = new Map<string, typeof rows>()
  for (const r of rows) byAmount.set(keyOf(r), [...(byAmount.get(keyOf(r)) ?? []), r])
  const used = new Set<number>()
  for (const { id, entryDate, own } of targets) {
    const ref = own.subAccountId == null ? null : refOf.get(own.subAccountId)
    const [best] = (byAmount.get(keyOf(own)) ?? [])
      .filter((r) => !used.has(r.entryId) && daysApart(r.date, entryDate) <= MAX_DAYS)
      .filter((r) => r.subAccountId == null || r.subAccountId === own.subAccountId)
      .filter((r) => !ref || !importedFrom.get(r.entryId)?.has(ref))
      .sort(
        (a, b) =>
          daysApart(a.date, entryDate) - daysApart(b.date, entryDate) || a.entryId - b.entryId,
      )
    if (!best) continue
    used.add(best.entryId)
    found.set(id, {
      kind: 'recorded',
      entryId: best.entryId,
      label: `${Number(best.date.slice(5, 7))}/${Number(best.date.slice(8))} ${best.description ?? '（摘要なし）'}`,
      confidence: best.subAccountId == null ? 'medium' : 'high',
    })
  }
  return found
}

/**
 * 確認待ちの下書きに、科目を選ぶ以外の片づけ方の候補を付ける。
 * 記帳済みの取引 → 名義まで合った請求書 → 摘要に振替とある振替 → 金額だけの一致 → 科目の分け方、の順で確かなものを採る。
 */
export function withSuggestions(db: DataDb, drafts: DraftView[]): DraftView[] {
  const recorded = recordedElsewhere(db, drafts)
  const deposits = imported(drafts).filter((d) => d.own.side === 'debit')
  const payers = payersOf(db, deposits)
  const invoices = invoiceSuggestions(
    db,
    deposits.map((d) => ({
      id: d.id,
      date: d.entryDate,
      amount: d.own.amount,
      description: d.description ?? '',
      payerId: payers.get(d.id)?.id ?? null,
    })),
  )
  const transfers = new Map<number, DraftSuggestion>()
  for (const { out, in: into, confidence } of listTransferCandidates(db)) {
    const pair = {
      kind: 'transfer',
      outRawId: out.id,
      inRawId: into.id,
      confidence: confidence === 'strong' ? 'high' : 'medium',
    } as const
    transfers.set(out.id, { ...pair, label: into.label })
    transfers.set(into.id, { ...pair, label: out.label })
  }
  const candidates = new Map(
    drafts.map((d) => [
      d.id,
      [
        recorded.get(d.id),
        invoices.get(d.id),
        d.rawId == null ? undefined : transfers.get(d.rawId),
      ].filter((s) => s !== undefined),
    ]),
  )
  const { splits, uncovered } = splitSuggestions(
    db,
    drafts.filter((d) => !candidates.get(d.id)!.some((s) => s.confidence === 'high')),
    payers,
  )
  const cards = unlinkedCards(db, drafts)
  return drafts.map((d) => {
    const found = [...candidates.get(d.id)!, ...(splits.has(d.id) ? [splits.get(d.id)!] : [])]
    // 売上を立てずに回収だけを確定すると、売上が抜けて売掛金がマイナスになるので、そのまま確定させない。
    const origin = uncovered.has(d.id)
      ? {
          ...d.origin,
          confidence: 'medium' as const,
          reason: '売掛金の残りより多い入金（売上をまだ入れていないかもしれません）',
        }
      : d.origin
    return {
      ...d,
      origin,
      suggestion: found.find((s) => s.confidence === 'high') ?? found[0] ?? null,
      card: cards.get(d.id) ?? null,
    }
  })
}
