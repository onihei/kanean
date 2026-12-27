import { describe, expect, it } from 'vitest'
import { axisLabel, chartScale, columnX, niceStep } from '../chart.js'

describe('グラフの目盛り', () => {
  it('間隔は 1-2-5 の切りのよい数', () => {
    expect([0.7, 1, 1.1, 3, 6, 12_000, 230_000].map(niceStep)).toEqual([
      1, 1, 2, 5, 10, 20_000, 500_000,
    ])
    expect([0, -1, NaN, Infinity].map(niceStep)).toEqual([1, 1, 1, 1])
  })

  it('目盛りは 0 を含み、すべての値が枠に収まる', () => {
    const { ticks, toY, zeroY } = chartScale([-120_000, 780_000], 10, 210)
    expect(ticks).toContain(0)
    expect(toY(780_000)).toBeGreaterThanOrEqual(10)
    expect(toY(-120_000)).toBeLessThanOrEqual(210)
    expect(zeroY).toBe(toY(0))
  })

  it('すべて0でも割り算が壊れない', () => {
    const { ticks, zeroY } = chartScale([0, 0], 10, 210)
    expect(ticks).toEqual([0, 1])
    expect(zeroY).toBe(210)
  })

  it('軸の文字は万・億に縮め、負の数は △', () => {
    expect([0, 9_500, 125_000, -200_000, 230_000_000].map(axisLabel)).toEqual([
      '0',
      '9,500',
      '12.5万',
      '△20万',
      '2.3億',
    ])
  })

  it('並べた棒は 2px あけて、月の帯の中央に寄せる', () => {
    const [a, b] = [columnX(0, 0, 2, 60, 0), columnX(0, 1, 2, 60, 0)]
    expect(b.x - (a.x + a.w)).toBeCloseTo(2)
    expect(a.x).toBeCloseTo(60 - (b.x + b.w))
  })
})
