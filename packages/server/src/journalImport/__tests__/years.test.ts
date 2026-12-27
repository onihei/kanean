import { describe, expect, it } from 'vitest'
import { planYears } from '../years.js'

const TODAY = '2026-12-20'
const counts = new Map([
  [2023, 300],
  [2025, 280],
  [2026, 40],
  [2031, 1],
])
const states = (chosen?: number[], years: { year: number; status: string }[] = []) =>
  planYears(counts, { years, hasOpening: false }, TODAY, { years: chosen }).map(
    (y) => `${y.year} ${y.state}${y.chosen ? ' ✓' : ''}`,
  )

describe('まだ年度の無い帳簿で、ファイルのどの年から始めるか', () => {
  it('はじめは、仕訳のいちばん多い年を選んでおく', () => {
    expect(states()).toEqual(['2023 new ✓', '2025 gap', '2026 gap', '2031 future'])
  })

  it('印を外せば、ほかの年からも始められる。選んだ年とつながる年は、一緒に足せる', () => {
    expect(states([])).toEqual(['2023 new', '2025 new', '2026 new', '2031 future'])
    expect(states([2026])).toEqual(['2023 gap', '2025 new', '2026 new ✓', '2031 future'])
    expect(states([2025, 2026])).toEqual(['2023 gap', '2025 new ✓', '2026 new ✓', '2031 future'])
  })

  it('もう年度のある帳簿では、続く年だけを足せる', () => {
    expect(states(undefined, [{ year: 2025, status: 'open' }])).toEqual([
      '2023 gap',
      '2025 open ✓',
      '2026 new ✓',
      '2031 future',
    ])
  })
})
