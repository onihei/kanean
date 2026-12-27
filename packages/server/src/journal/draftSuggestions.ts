import type { DraftSuggestion, DraftView } from '@kanean/shared'
import type { DataDb } from '../db/router.js'
import { invoiceSuggestions } from '../documents/receivables.js'
import { listTransferCandidates } from '../import/settlement.js'
import { unlinkedCards } from './cardPayments.js'
import { findRecorded, imported, movementsOf } from './duplicates.js'
import { payersOf } from './payers.js'
import { splitSuggestions } from './split.js'

/** もう記帳してある取引の候補。 */
function recordedElsewhere(db: DataDb, drafts: readonly DraftView[]): Map<number, DraftSuggestion> {
  return new Map(
    [...findRecorded(db, movementsOf(drafts))].map(([id, r]) => [
      id,
      {
        kind: 'recorded',
        entryId: r.entryId,
        label: `${Number(r.date.slice(5, 7))}/${Number(r.date.slice(8))} ${r.description ?? '（摘要なし）'}`,
        confidence: r.subAccountId === null ? 'medium' : 'high',
      },
    ]),
  )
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
