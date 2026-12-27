import { describe, expect, it } from 'vitest'
import { eraMonthText, eraOf, eraYearText } from '../era.js'

describe('和暦', () => {
  it('改元の日で分かれる', () => {
    expect(eraOf('2019-04-30')).toEqual({ era: '平成', year: 31 })
    expect(eraOf('2019-05-01')).toEqual({ era: '令和', year: 1 })
    expect(eraOf('1989-01-07')).toEqual({ era: '昭和', year: 64 })
    expect(eraOf('1989-01-08')).toEqual({ era: '平成', year: 1 })
  })

  it('年分は、その年の終わりの元号で呼び、1年は元年と書く', () => {
    expect(eraYearText(2026)).toBe('令和8年')
    expect(eraYearText(2019)).toBe('令和元年')
    expect(eraYearText(2018)).toBe('平成30年')
  })

  it('取得年月は、その月の元号で書く', () => {
    expect(eraMonthText('2024-08-01')).toBe('令和6年8月')
    expect(eraMonthText('2019-04-20')).toBe('平成31年4月')
  })
})
