import { and, asc, eq } from 'drizzle-orm'
import {
  accountCategories,
  accounts,
  journalEntries,
  journalLines,
  mappingHistory,
  statementItems,
} from '../db/data/schema.js'
import type { DataDb } from '../db/router.js'
import { foldBankText } from '../journal/bankText.js'
import { SUSPENSE_ACCOUNT } from '../import/precondition.js'

/**
 * 取り込んだ仕訳帳から、摘要と科目の組み合わせを覚える（accounting-spec の相手科目の推測）。
 *
 * 銀行やカードの明細から作った仕訳は、会計ソフトが変わっても摘要が明細のままのことが多い。前の会計ソフトで付けた
 * 科目を覚えておけば、このアプリで初めて明細を取り込むときから、同じ科目を選べる。
 */

/** mapping_history.source_type。口座ごとの学習とは別に持ち、そちらに無いときだけ見る。 */
export const FORMER_JOURNAL = 'journal_csv'

/** 同じ摘要がいつも同じ科目とは限らない。大半（3分の2）が同じ科目のものだけ覚える。 */
const MOSTLY = 2 / 3

/** 口座・カードの相手の科目を、取り込んだ仕訳から数え直して覚える。覚えた摘要の数を返す。 */
export function learnFromJournals(db: DataDb): number {
  const kind = new Map(
    db
      .select({ id: accounts.id, name: accounts.name, category: accountCategories.name })
      .from(accounts)
      .innerJoin(statementItems, eq(accounts.statementItemId, statementItems.id))
      .innerJoin(accountCategories, eq(statementItems.categoryId, accountCategories.id))
      .all()
      .map(
        (a) =>
          [
            a.id,
            a.name === SUSPENSE_ACCOUNT
              ? 'suspense'
              : a.name === '未払金'
                ? 'card'
                : a.category === '現金及び預金' && a.name !== '現金'
                  ? 'bank'
                  : 'other',
          ] as const,
      ),
  )
  const entries = new Map<
    number,
    {
      text: string
      date: string
      lines: { accountId: number; subAccountId: number | null; taxCategoryId: number | null }[]
    }
  >()
  for (const { id, text, date, ...line } of db
    .select({
      id: journalEntries.id,
      text: journalEntries.description,
      date: journalEntries.entryDate,
      accountId: journalLines.accountId,
      subAccountId: journalLines.subAccountId,
      taxCategoryId: journalLines.taxCategoryId,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
    .where(and(eq(journalEntries.source, FORMER_JOURNAL), eq(journalEntries.status, 'confirmed')))
    .orderBy(asc(journalEntries.id), asc(journalLines.lineNo))
    .all()) {
    const entry = entries.get(id) ?? { text: text ?? '', date, lines: [] }
    entry.lines.push(line)
    entries.set(id, entry)
  }

  type Use = {
    line: { accountId: number; subAccountId: number | null; taxCategoryId: number | null }
    count: number
    last: string
  }
  const uses = new Map<string, Map<string, Use>>()
  for (const { text, date, lines } of entries.values()) {
    const pattern = foldBankText(text)
    if (pattern.length < 2 || lines.length !== 2) continue
    // 銀行の明細なら預金の相手、カードの明細なら未払金の相手。カード代金の引き落とし（未払金と預金）は、未払金が相手になる。
    const own = lines.findIndex((l) => kind.get(l.accountId) === 'bank')
    const account = own >= 0 ? own : lines.findIndex((l) => kind.get(l.accountId) === 'card')
    const counter = lines[1 - account]
    if (
      account < 0 ||
      !counter ||
      kind.get(counter.accountId) === 'bank' ||
      kind.get(counter.accountId) === 'suspense'
    )
      continue
    const byAccount = uses.get(pattern) ?? new Map<string, Use>()
    const key = `${counter.accountId}/${counter.subAccountId ?? ''}`
    const use = byAccount.get(key) ?? { line: counter, count: 0, last: date }
    use.count++
    if (date >= use.last) Object.assign(use, { line: counter, last: date })
    byAccount.set(key, use)
    uses.set(pattern, byAccount)
  }

  db.delete(mappingHistory).where(eq(mappingHistory.sourceType, FORMER_JOURNAL)).run()
  let learned = 0
  for (const [pattern, byAccount] of uses) {
    const all = [...byAccount.values()].sort((a, b) => b.count - a.count)
    const [top] = all
    if (top.count < all.reduce((s, u) => s + u.count, 0) * MOSTLY) continue
    const { accountId, subAccountId, taxCategoryId } = top.line
    db.insert(mappingHistory)
      .values({
        sourceType: FORMER_JOURNAL,
        pattern,
        accountId,
        subAccountId,
        taxCategoryId,
        hitCount: top.count,
        lastUsedAt: top.last,
      })
      .run()
    learned++
  }
  return learned
}
