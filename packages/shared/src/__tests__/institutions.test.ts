import { describe, expect, it } from 'vitest'
import { INSTITUTIONS, institutionOf } from '../institutions.js'

describe('よく使われる銀行・カード', () => {
  it('同じ名前が2つ無い', () => {
    expect(new Set(INSTITUTIONS.map((i) => i.name)).size).toBe(INSTITUTIONS.length)
  })

  it('カードには、引き落としの名義がある（3文字より短いと、ほかの明細にも当たる）', () => {
    for (const i of INSTITUTIONS.filter((i) => i.kind === 'card')) {
      expect(i.payeeNames?.length, i.name).toBeGreaterThan(0)
      expect(
        i.payeeNames!.every((n) => n.length >= 3),
        i.name,
      ).toBe(true)
    }
  })

  it('付け足しのある名前からも、どの銀行・カードかが分かる。長い名前を先に見る', () => {
    expect(institutionOf('三井住友カード 仕事用')?.name).toBe('三井住友カード')
    expect(institutionOf('PayPay銀行')?.name).toBe('PayPay銀行')
    expect(institutionOf('PayPay')?.name).toBe('PayPay')
    expect(institutionOf('青葉信用金庫')).toBeUndefined()
  })
})
