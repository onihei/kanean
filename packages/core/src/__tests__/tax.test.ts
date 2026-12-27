import { describe, it, expect } from 'vitest'
import { yen } from '@kanean/shared'
import { nationalTaxOf, inclusiveTax, exclusiveTax } from '../tax.js'

describe('inclusiveTax — 税込からの内税逆算（§4.2）', () => {
  it('110,000(10%) → 10,000 / 1,100(10%) → 100', () => {
    expect(inclusiveTax(yen(110_000), 10)).toBe(10_000)
    expect(inclusiveTax(yen(1_100), 10)).toBe(100)
  })
  it('端数は既定 floor（1,078 の8%内税 = 79.85 → 79）', () => {
    expect(inclusiveTax(yen(1_078), 8)).toBe(79) // 1078×8/108
    expect(inclusiveTax(yen(1_078), 8, 'ceil')).toBe(80)
    expect(inclusiveTax(yen(1_078), 8, 'round')).toBe(80)
  })
  it('8%: 10,800 → 800', () => {
    expect(inclusiveTax(yen(10_800), 8)).toBe(800)
  })
  it('率0/負は0', () => {
    expect(inclusiveTax(yen(1_000), 0)).toBe(0)
    expect(inclusiveTax(yen(1_000), -1)).toBe(0)
  })
})

describe('exclusiveTax — 税抜（本体）からの税額（§4.2）', () => {
  it('本体100,000(10%) → 10,000', () => {
    expect(exclusiveTax(yen(100_000), 10)).toBe(10_000)
  })
  it('端数 floor（本体999×10%=99.9→99）', () => {
    expect(exclusiveTax(yen(999), 10)).toBe(99)
  })
})

describe('nationalTaxOf — 課税標準額に対する国税', () => {
  it('円未満を切り捨てる', () => {
    expect(nationalTaxOf(yen(1_111_000), 8)).toBe(69_326) // 1,111,000×6.24% = 69,326.4
    expect(nationalTaxOf(yen(1_153_000), 10)).toBe(89_934)
    expect(nationalTaxOf(yen(999), 10)).toBe(77) // 999×7.8% = 77.922
  })
})
