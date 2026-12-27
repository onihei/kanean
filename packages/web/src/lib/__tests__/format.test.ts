import { describe, expect, it } from 'vitest'
import { fmtSize, monthBounds, parseMoney, yen, yenText } from '../format.js'

describe('金額の文字', () => {
  it('負の数は △ を付け、文の中では円を付ける', () => {
    expect(yenText(1234567)).toBe('1,234,567')
    expect(yenText(-1234)).toBe('△1,234')
    expect(yen(0)).toBe('0円')
  })
})

describe('打たれた金額', () => {
  it('全角・区切り・円記号・貼り付けた文字をそのまま受ける', () => {
    for (const t of ['1234', '1,234', '￥1,234', '１，２３４円', ' 1 234 ', '1,234.56'])
      expect(parseMoney(t), t).toBe(1234)
  })

  it('数字が無ければ null', () => {
    for (const t of ['', '円', 'abc', '-', '.5']) expect(parseMoney(t), t).toBeNull()
  })

  it('負の数は、許した欄でだけ受ける', () => {
    for (const t of ['-1,234', '−1234', '△1,234', '▲1234', 'ー1234']) {
      expect(parseMoney(t, true), t).toBe(-1234)
      expect(parseMoney(t), t).toBe(1234)
    }
  })

  it('長すぎる数は12桁で切る（1兆円未満）', () => {
    expect(parseMoney('9'.repeat(20))).toBe(999_999_999_999)
  })
})

describe('月の初日と末日', () => {
  it('大の月・小の月・うるう年', () => {
    expect(monthBounds('2026-01')).toEqual({ from: '2026-01-01', to: '2026-01-31' })
    expect(monthBounds('2026-04')).toEqual({ from: '2026-04-01', to: '2026-04-30' })
    expect(monthBounds('2024-02').to).toBe('2024-02-29')
    expect(monthBounds('2026-02').to).toBe('2026-02-28')
  })
})

describe('ファイルの大きさ', () => {
  it('読みやすい単位にする', () => {
    expect([fmtSize(null), fmtSize(500), fmtSize(2048), fmtSize(5 * 1024 * 1024)]).toEqual([
      '',
      '500B',
      '2.0KB',
      '5.0MB',
    ])
  })
})
