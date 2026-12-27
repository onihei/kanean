import type { RuleCondition } from '../api.js'
import { yenText } from './format.js'

const DIRECTIONS = { in: '入金', out: '出金' } as const

/** ルールの条件を読み下す。main は明細を見分けるいちばんの手がかり、rest は残りの条件。 */
export function describeRule(
  rule: RuleCondition,
  accountName: string | undefined,
): { main: string; rest: string[] } {
  const parts: string[] = []
  if (rule.matchValue)
    parts.push(
      {
        contains: `「${rule.matchValue}」を含む`,
        equals: `「${rule.matchValue}」と同じ`,
        regex: `「${rule.matchValue}」に合う（正規表現）`,
      }[rule.matchOp],
    )
  const { amountMin: min, amountMax: max } = rule
  if (min !== null && max !== null)
    parts.push(min === max ? `${yenText(min)}円ちょうど` : `${yenText(min)}〜${yenText(max)}円`)
  else if (min !== null) parts.push(`${yenText(min)}円以上`)
  else if (max !== null) parts.push(`${yenText(max)}円以下`)
  if (rule.direction !== 'any') parts.push(DIRECTIONS[rule.direction])
  if (rule.accountRef !== null) parts.push(accountName ?? '連携を外した口座')
  return { main: parts[0], rest: parts.slice(1) }
}

/** 当てはめる明細を絞る条件が、何か1つでもあるか。 */
export const hasCondition = (rule: RuleCondition): boolean =>
  rule.matchValue.trim() !== '' ||
  rule.amountMin !== null ||
  rule.amountMax !== null ||
  rule.accountRef !== null
