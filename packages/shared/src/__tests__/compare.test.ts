import { describe, expect, it } from 'vitest'
import { compareCell } from '../compare.js'

const pct = (current: number, prior: number) => compareCell(current, prior).deltaPct

describe('前期との比較', () => {
  it('増減率は小数1桁に丸め、減ったときは負にする', () => {
    expect(compareCell(330_000, 200_000)).toEqual({
      current: 330_000,
      prior: 200_000,
      delta: 130_000,
      deltaPct: 65,
    })
    expect(pct(314_000, 182_000)).toBe(72.5)
    expect(pct(0, 8_000)).toBe(-100)
    expect(pct(100_000, 100_001)).toBe(0)
  })

  it('前期が0か赤字のとき、10倍を超えて増えたときは、率を出さない', () => {
    expect(pct(5_000, 0)).toBeNull()
    expect(pct(200_000, -100_000)).toBeNull()
    expect(pct(4_468_484, 133_864)).toBeNull()
    expect(pct(1_099_000, 100_000)).toBe(999)
    expect(pct(1_100_000, 100_000)).toBeNull()
  })
})
