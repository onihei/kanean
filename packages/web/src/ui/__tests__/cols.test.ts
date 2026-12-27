import { describe, expect, it } from 'vitest'
import { widthOf, widthOfYen, yenCell } from '../cols.js'

describe('列の幅', () => {
  it('金額の幅は、文字にして数えたときと同じ', () => {
    for (const v of [0, 7, 980, 1_234, 128_000, 1_234_567, 9_876_543_210])
      expect(widthOfYen(v)).toBe(widthOf(v.toLocaleString()))
    expect(widthOfYen(-1_234)).toBeGreaterThan(widthOfYen(1_234))
  })

  it('全角は数字より広く、桁区切りと半角カナは狭い', () => {
    expect(widthOf('売上')).toBeGreaterThan(widthOf('10'))
    expect(widthOf('1,0')).toBeLessThan(widthOf('100'))
    expect(widthOf('ｽｲｶ')).toBeLessThan(widthOf('123'))
  })

  it('いちばん長い額に合わせる。空の列でも壊れない', () => {
    expect(yenCell([100, null, 12_345_678, undefined])).toBe(yenCell([12_345_678]))
    expect(yenCell([])).toContain('calc(0.00ch')
  })
})
