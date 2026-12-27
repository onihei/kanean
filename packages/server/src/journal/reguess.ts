import type { DraftView } from '@kanean/shared'
import { eq, inArray } from 'drizzle-orm'
import { importBatches, journalEntries, rawTransactions } from '../db/data/schema.js'
import { openFiscalYears } from '../db/lookups.js'
import type { DataDb, DataTx } from '../db/router.js'
import { listDrafts, updateLineAccount } from './confirm.js'
import { counterGuesser, proposalJson, type CounterGuess, type Guesser } from './counterAccount.js'
import type { RawLike } from './suggest.js'

/** 取り込んだあとで科目が分かるようになった下書き（ルールを作った・カードを追加した）に、科目を当て直す。利用者が選んだ科目には触らない。 */

/** 確認待ちのうち、まだ利用者が科目を選んでいない、取り込んだままの下書き（明細の id → 下書き）。 */
export function untouchedDrafts(db: DataDb): Map<number, DraftView> {
  const years = openFiscalYears(db).map((y) => y.id)
  const drafts = listDrafts(db, years).filter(
    (d) => d.rawId !== null && d.source !== 'transfer' && !d.edited && d.lines.length === 2,
  )
  return new Map(drafts.map((d) => [d.rawId!, d]))
}

export function setGuess(
  tx: DataTx,
  draft: DraftView,
  { accountId, subAccountId, taxCategoryId, source, reason, confidence }: CounterGuess,
): void {
  updateLineAccount(tx, draft.lines[1].id, { accountId, subAccountId, taxCategoryId })
  tx.update(journalEntries).set({ source }).where(eq(journalEntries.id, draft.id)).run()
  tx.update(rawTransactions)
    .set({
      suggestedAccountId: accountId,
      suggestedSubAccountId: subAccountId,
      suggestedTaxCategoryId: taxCategoryId,
      proposalJson: proposalJson({ reason, confidence }),
    })
    .where(eq(rawTransactions.id, draft.rawId!))
    .run()
}

/**
 * カードや通販を追加したとき、前に取り込んだ明細のうち、そこへの支払いだと分かるようになったものに科目を当てる。
 * 引き落としを先に取り込んでいると、追加したあとも「科目を選ぶ」のまま残ってしまうため。直した件数を返す。
 */
export function assignPayments(db: DataDb, subAccountId: number): number {
  const drafts = untouchedDrafts(db)
  if (drafts.size === 0) return 0
  const guessers = new Map<string, Guesser>()
  const rows = db
    .select({
      id: rawTransactions.id,
      txnDate: rawTransactions.txnDate,
      description: rawTransactions.description,
      amount: rawTransactions.amount,
      direction: rawTransactions.direction,
      accountRef: rawTransactions.accountRef,
      sourceType: importBatches.sourceType,
    })
    .from(rawTransactions)
    .innerJoin(importBatches, eq(rawTransactions.batchId, importBatches.id))
    .where(inArray(rawTransactions.id, [...drafts.keys()]))
    .all()
  const found = rows.flatMap(({ id, sourceType, ...raw }) => {
    const key = `${sourceType} ${raw.accountRef}`
    if (!guessers.has(key)) guessers.set(key, counterGuesser(db, sourceType, raw.accountRef))
    const guess = guessers.get(key)!({ ...raw, direction: raw.direction as RawLike['direction'] })
    const draft = drafts.get(id)!
    return guess?.subAccountId === subAccountId && draft.lines[1].subAccountId !== subAccountId
      ? [{ draft, guess }]
      : []
  })
  db.transaction((tx) => found.forEach(({ draft, guess }) => setGuess(tx, draft, guess)))
  return found.length
}
