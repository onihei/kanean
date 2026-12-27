import { describe, expect, it } from 'vitest'
import type { RuleCondition } from '../../api.js'
import { describeRule, hasCondition } from '../rules.js'

const rule = (over: Partial<RuleCondition>): RuleCondition => ({
  matchOp: 'contains',
  matchValue: '',
  direction: 'any',
  amountMin: null,
  amountMax: null,
  accountRef: null,
  ...over,
})

describe('ルールの条件の読み下し', () => {
  it('摘要を先頭に、残りの条件を続ける', () => {
    expect(
      describeRule(
        rule({ matchValue: 'ソラノワ', direction: 'out', amountMin: 80000, accountRef: 'ufj-1' }),
        '三菱UFJ銀行',
      ),
    ).toEqual({ main: '「ソラノワ」を含む', rest: ['80,000円以上', '出金', '三菱UFJ銀行'] })
    expect(describeRule(rule({ matchOp: 'equals', matchValue: 'AWS' }), undefined)).toEqual({
      main: '「AWS」と同じ',
      rest: [],
    })
  })

  it('摘要の条件が無ければ、金額や口座が先頭になる', () => {
    expect(
      describeRule(rule({ amountMin: 980, amountMax: 980, direction: 'out' }), undefined),
    ).toEqual({ main: '980円ちょうど', rest: ['出金'] })
    expect(describeRule(rule({ amountMin: 1000, amountMax: 5000 }), undefined).main).toBe(
      '1,000〜5,000円',
    )
    expect(describeRule(rule({ amountMax: 5000 }), undefined).main).toBe('5,000円以下')
    expect(describeRule(rule({ accountRef: 'gone' }), undefined).main).toBe('連携を外した口座')
  })

  it('入出金の向きだけでは、条件があるとみなさない', () => {
    expect(hasCondition(rule({ direction: 'out', matchValue: ' ' }))).toBe(false)
    expect(hasCondition(rule({ amountMax: 0 }))).toBe(true)
  })
})
