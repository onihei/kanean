import type { RuleCondition } from '@kanean/shared'
import { foldBankText } from './bankText.js'

/**
 * 取込明細 → 相手科目のサジェスト（data-model §2.9）。純関数。
 * 優先: (1) 自動仕訳ルール（上にあるものから順に、最初に当てはまったもの）
 *       (2) 過去に確定した仕訳（同じ摘要 → 長く一致した摘要 → 確定した回数の多い順）
 */

export interface RuleLike extends RuleCondition {
  resultAccountId: number
  resultSubAccountId: number | null
  resultTaxCategoryId: number | null
}

export interface HistoryLike {
  sourceType: string
  pattern: string
  accountId: number
  subAccountId: number | null
  taxCategoryId: number | null
  isSplit?: boolean
  hitCount: number
  lastUsedAt?: string | null
}

export interface RawLike {
  description: string
  amount: number
  direction: 'in' | 'out'
  accountRef: string
}

export interface Suggestion {
  accountId: number
  subAccountId: number | null
  taxCategoryId: number | null
  reason: 'rule' | 'history'
  /** 当たったルールの摘要の条件・過去の摘要。 */
  matched: string
  /** 過去に確定した回数（ルールは 0）。 */
  hitCount: number
  /** 前回は複数の科目に分けた仕訳だった。 */
  isSplit: boolean
  /** 最後に確定した日時（ルールは null）。 */
  usedAt: string | null
}

/** 見比べる形にそろえた摘要。明細1件につき1度だけ作る。 */
const textForms = (description: string) => ({
  plain: description,
  wide: description.normalize('NFKC'),
  folded: foldBankText(description),
})
type TextForms = ReturnType<typeof textForms>

function textMatcher({ matchOp, matchValue }: RuleCondition): (text: TextForms) => boolean {
  if (matchValue === '') return () => true
  if (matchOp === 'regex') {
    const pattern = new RegExp(matchValue, 'i')
    // 明細は半角カナのまま届くことがあるので、全角にそろえた文字でも見る。
    return (t) => pattern.test(t.plain) || pattern.test(t.wide)
  }
  const wanted = foldBankText(matchValue)
  return matchOp === 'equals' ? (t) => t.folded === wanted : (t) => t.folded.includes(wanted)
}

function compile(rule: RuleCondition): (raw: RawLike, text: TextForms) => boolean {
  const matchesText = textMatcher(rule)
  const { direction, amountMin, amountMax, accountRef } = rule
  return (raw, text) =>
    (direction === 'any' || direction === raw.direction) &&
    (accountRef === null || accountRef === raw.accountRef) &&
    (amountMin === null || raw.amount >= amountMin) &&
    (amountMax === null || raw.amount <= amountMax) &&
    matchesText(text)
}

/** ルールの条件を、明細に合うかを答える関数にする。 */
export function ruleMatcher(rule: RuleCondition): (raw: RawLike) => boolean {
  const matches = compile(rule)
  return (raw) => matches(raw, textForms(raw.description))
}

/** 当てはめる順に並んだルールを、明細に最初に合うものを引く関数にする。 */
export function firstRule<R extends RuleCondition>(
  rules: readonly R[],
): (raw: RawLike) => R | undefined {
  const compiled = rules.map((rule) => ({ rule, matches: compile(rule) }))
  return (raw) => {
    const text = textForms(raw.description)
    return compiled.find((c) => c.matches(raw, text))?.rule
  }
}

/** ルール → 履歴の順でサジェストを決める。該当なしは null。 */
export function suggest(
  raw: RawLike,
  ctx: {
    ruleFor: (raw: RawLike) => RuleLike | undefined
    history: readonly HistoryLike[]
    sourceType: string
  },
): Suggestion | null {
  const rule = ctx.ruleFor(raw)
  if (rule) {
    return {
      accountId: rule.resultAccountId,
      subAccountId: rule.resultSubAccountId,
      taxCategoryId: rule.resultTaxCategoryId,
      reason: 'rule',
      matched: rule.matchValue,
      hitCount: 0,
      isSplit: false,
      usedAt: null,
    }
  }

  const hit = ctx.history
    .filter((h) => h.sourceType === ctx.sourceType && raw.description.includes(h.pattern))
    // 含む・含まれるの関係なので、長い摘要ほど具体的。全文の一致が必ず先に来る。
    .sort((a, b) => b.pattern.length - a.pattern.length || b.hitCount - a.hitCount)[0]
  if (hit) {
    return {
      accountId: hit.accountId,
      subAccountId: hit.subAccountId,
      taxCategoryId: hit.taxCategoryId,
      reason: 'history',
      matched: hit.pattern,
      hitCount: hit.hitCount,
      isSplit: hit.isSplit ?? false,
      usedAt: hit.lastUsedAt ?? null,
    }
  }

  return null
}
