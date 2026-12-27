import { describe, expect, it } from 'vitest'
import { periodLabel, rangeOf } from '../period.js'

describe('帳票の期間', () => {
  it('通年・その月だけ・年初からの累計', () => {
    expect(rangeOf({ month: null, upTo: true })).toEqual({})
    expect(rangeOf({ month: '2026-02', upTo: false })).toEqual({
      from: '2026-02-01',
      to: '2026-02-28',
    })
    expect(rangeOf({ month: '2026-11', upTo: true })).toEqual({
      from: '2026-01-01',
      to: '2026-11-30',
    })
  })

  it('名前', () => {
    expect(periodLabel({ month: null, upTo: false }, 2026)).toBe('2026年')
    expect(periodLabel({ month: '2026-11', upTo: false }, 2026)).toBe('2026年11月')
    expect(periodLabel({ month: '2026-11', upTo: true }, 2026)).toBe('2026年1月〜11月')
    expect(periodLabel({ month: '2026-01', upTo: true }, 2026)).toBe('2026年1月')
  })
})
