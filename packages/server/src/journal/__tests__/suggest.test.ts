import { describe, it, expect } from 'vitest'
import {
  firstRule,
  ruleMatcher,
  suggest,
  type HistoryLike,
  type RawLike,
  type RuleLike,
} from '../suggest.js'

const anyRow: RuleLike = {
  matchOp: 'contains',
  matchValue: '',
  direction: 'any',
  amountMin: null,
  amountMax: null,
  accountRef: null,
  resultAccountId: 1,
  resultSubAccountId: null,
  resultTaxCategoryId: null,
}

describe('ruleMatcher', () => {
  const raw: RawLike = {
    description: '東京電力エナジーパートナー',
    amount: 8000,
    direction: 'out',
    accountRef: 'ufj-1',
  }
  const matches = (rule: Partial<RuleLike>, row: Partial<RawLike> = {}) =>
    ruleMatcher({ ...anyRow, ...rule })({ ...raw, ...row })

  it('摘要: 含む・同じ・正規表現', () => {
    expect(matches({ matchValue: '東京電力' })).toBe(true)
    expect(matches({ matchOp: 'equals', matchValue: '東京電力' })).toBe(false)
    expect(matches({ matchOp: 'equals', matchValue: '東京電力 エナジーパートナー' })).toBe(true)
    expect(matches({ matchOp: 'regex', matchValue: '^東京(電力|ガス)' })).toBe(true)
  })

  it('半角カナ・小さい字・大文字と小文字の違いを区別しない', () => {
    expect(matches({ matchValue: 'スターバックス' }, { description: 'ｽﾀ-ﾊﾞﾂｸｽ ｺ-ﾋ-' })).toBe(true)
    expect(matches({ matchValue: 'aws' }, { description: 'AWS EMEA' })).toBe(true)
    expect(
      matches({ matchOp: 'regex', matchValue: 'ローン|github' }, { description: 'ﾛｰﾝ ﾍﾝｻｲ' }),
    ).toBe(true)
    expect(
      matches({ matchOp: 'regex', matchValue: 'ローン|github' }, { description: 'GITHUB, INC.' }),
    ).toBe(true)
  })

  it('金額は両端を含む範囲', () => {
    expect(matches({ amountMin: 8000, amountMax: 8000 })).toBe(true)
    expect(matches({ amountMin: 8001 })).toBe(false)
    expect(matches({ amountMax: 7999 })).toBe(false)
  })

  it('書いた条件のすべてに合うときだけ当てはまる', () => {
    const rule = {
      matchValue: '東京電力',
      direction: 'out',
      amountMax: 10000,
      accountRef: 'ufj-1',
    } as const
    expect(matches(rule)).toBe(true)
    expect(matches(rule, { direction: 'in' })).toBe(false)
    expect(matches(rule, { amount: 10001 })).toBe(false)
    expect(matches(rule, { accountRef: 'ufj-2' })).toBe(false)
    expect(matches(rule, { description: '東京ガス' })).toBe(false)
  })
})

describe('suggest', () => {
  const raw: RawLike = {
    description: 'AMAZON.CO.JP',
    amount: 3000,
    direction: 'out',
    accountRef: 'visa-1',
  }
  const decide = (ctx: { rules?: RuleLike[]; history?: HistoryLike[]; sourceType?: string }) =>
    suggest(raw, {
      ruleFor: firstRule(ctx.rules ?? []),
      history: ctx.history ?? [],
      sourceType: ctx.sourceType ?? 'card_mufg_visa',
    })
  const past = (
    accountId: number,
    hitCount: number,
    sourceType = 'card_mufg_visa',
  ): HistoryLike => ({
    sourceType,
    pattern: 'AMAZON',
    accountId,
    subAccountId: null,
    taxCategoryId: null,
    hitCount,
  })

  it('並んだ順に見て、最初に合ったルールを使う。過去の仕訳より先', () => {
    const rules = [
      { ...anyRow, matchValue: '楽天', resultAccountId: 7 },
      { ...anyRow, matchValue: 'AMAZON', resultAccountId: 42, resultTaxCategoryId: 7 },
      { ...anyRow, matchValue: 'AMAZON', resultAccountId: 99 },
    ]
    expect(decide({ rules, history: [past(5, 9)] })).toMatchObject({
      accountId: 42,
      taxCategoryId: 7,
      reason: 'rule',
      matched: 'AMAZON',
    })
  })

  it('ルールが無ければ、確定した回数の多い過去の仕訳', () => {
    expect(decide({ history: [past(5, 3), past(6, 9)] })).toMatchObject({
      accountId: 6,
      reason: 'history',
    })
  })

  it('別の取込元の履歴は使わない', () => {
    expect(decide({ history: [past(5, 9, 'bank_ufj')] })).toBeNull()
  })

  it('該当なしは null', () => {
    expect(decide({})).toBeNull()
  })
})
