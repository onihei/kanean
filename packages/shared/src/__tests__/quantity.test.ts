import { describe, expect, it } from 'vitest'
import { documentLineAmount, isDocumentQuantity } from '../quantity.js'

describe('documentLineAmount', () => {
  it('小数の数量でも、掛け算の誤差なく円未満を切り捨てる', () => {
    expect(documentLineAmount(8_000, 1.25)).toBe(10_000)
    expect(documentLineAmount(100, 1.15)).toBe(115) // 浮動小数点の掛け算では 114.99…
    expect(documentLineAmount(333, 0.5)).toBe(166)
  })
  it('値引きの行は、マイナスのまま0に近いほうへ切り捨てる', () => {
    expect(documentLineAmount(-333, 0.5)).toBe(-166)
    expect(documentLineAmount(-5_000, 1)).toBe(-5_000)
  })
  it('数量は小数第3位まで', () => {
    expect([1, 0.125, 1.15, 0.0001, Number.NaN].map(isDocumentQuantity)).toEqual([
      true,
      true,
      true,
      false,
      false,
    ])
  })
})
