import { yen } from '@kanean/shared'
import { describe, expect, it } from 'vitest'
import { allot, householdTotal } from '../proration.js'

describe('家事按分', () => {
  const one = (amount: number, businessRatio: number) => householdTotal([{ amount, businessRatio }])

  it('家事分は円未満を切り捨てる（経費に残るほうが1円多くなる）', () => {
    expect(one(99_999, 60)).toBe(39_999)
    expect(one(50_000, 80)).toBe(10_000)
    expect(one(100_000, 38.1)).toBe(61_900)
    expect(one(100_000, 100)).toBe(0)
    expect(one(-3_000, 60)).toBe(0)
  })

  it('支払先で割合が違うときは、合計してから切り捨てる', () => {
    // 自宅の家賃は40%、コワーキングは仕事だけ
    expect(
      householdTotal([
        { amount: 1_408_000, businessRatio: 40 },
        { amount: 119_900, businessRatio: 100 },
      ]),
    ).toBe(844_800)
    expect(
      householdTotal([
        { amount: 101, businessRatio: 50 },
        { amount: 101, businessRatio: 50 },
      ]),
    ).toBe(101)
    // 返金は、同じ割合で差し引く
    expect(
      householdTotal([
        { amount: 100_000, businessRatio: 40 },
        { amount: -5_000, businessRatio: 40 },
      ]),
    ).toBe(57_000)
  })

  it('分けた額の合計は元の額と一致し、余りは端数の大きいところに入る', () => {
    expect(allot(yen(100), [1, 1, 1])).toEqual([34, 33, 33])
    expect(allot(yen(1_000), [10, 0, 30])).toEqual([250, 0, 750])
    // 82,411円と62,920円の半分ずつ。62,920円の側は割り切れるので、ちょうど半分になる
    expect(allot(yen(72_665), [82_411, 62_920])).toEqual([41_205, 31_460])
    // 返金のある支払先は、負の額になる
    expect(allot(yen(57_000), [100_000, -5_000])).toEqual([60_000, -3_000])
    expect(allot(yen(100), [7, 5, -1])!.reduce((t, p) => t + p, 0)).toBe(100)
    expect(
      allot(yen(999_999_999_999), [999_999_999_999_000, 1_000])!.reduce((t, p) => t + p, 0),
    ).toBe(999_999_999_999)
    expect(allot(yen(100), [0, 0])).toBeNull()
  })
})
