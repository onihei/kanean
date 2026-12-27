import type { PayeeRef } from '@kanean/shared'
import { and, eq, isNotNull } from 'drizzle-orm'
import type { DataDb } from '../db/router.js'
import { journalEntries, journalLines } from '../db/data/schema.js'

/** 明細の取引先。明細に無くても、同じ仕訳のほかの行に1つだけ付いていれば、それを使う。2つ以上なら決めない。 */
export function partnerResolver(
  db: DataDb,
  fiscalYearId: number,
): (l: { entryId: number; counterpartyId: number | null }) => number | null {
  const inEntry = new Map<number, Set<number>>()
  for (const { entryId, counterpartyId } of db
    .selectDistinct({ entryId: journalLines.entryId, counterpartyId: journalLines.counterpartyId })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
    .where(
      and(eq(journalEntries.fiscalYearId, fiscalYearId), isNotNull(journalLines.counterpartyId)),
    )
    .all()) {
    inEntry.set(entryId, (inEntry.get(entryId) ?? new Set<number>()).add(counterpartyId!))
  }
  return ({ entryId, counterpartyId }) => {
    const others = inEntry.get(entryId)
    return counterpartyId ?? (others?.size === 1 ? [...others][0] : null)
  }
}

const normal = (description: string | null): string => (description ?? '').normalize('NFKC')
/** 摘要から、「11月分」「12ガツブン」のような月を除いたもの。 */
const withoutMonth = (text: string): string =>
  text.replace(/(?:\d{2,4}年)?\d{1,2}(?:月|ガツ)(?:分|度|号|ブン)?/g, ' ').replace(/\(\s*\)/g, ' ')
const withoutNumbers = (text: string): string => text.replace(/\d+/g, ' ')
const tidy = (text: string): string =>
  text.replace(/\s+/g, ' ').replace(/^[\s・、,.:/~〜_#-]+|[\s・、,:/~〜_#-]+$/g, '')
/** 比べるための形。空白・記号・大文字小文字の違いは無いものとして扱う。 */
const fold = (text: string): string => text.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')

/** 支払先を1つの文字列にした鍵。取引先が付いていなければ摘要で見分け、毎月の支払いが1つにまとまるように月や番号は無視する。 */
export const payeeKey = ({ counterpartyId, description }: PayeeRef): string =>
  counterpartyId === null
    ? `d:${fold(withoutNumbers(withoutMonth(normal(description)))) || fold(normal(description))}`
    : `c:${counterpartyId}`

/** 同じ支払先の摘要をまとめた名前。番号だけが違うなら、番号も除く。 */
export function commonDescription(descriptions: Iterable<string | null>): string {
  const names = new Set(
    [...descriptions].map((d) => tidy(withoutMonth(normal(d))) || tidy(normal(d))),
  )
  const [first = ''] = names
  return names.size === 1 ? first : tidy(withoutNumbers(first))
}
