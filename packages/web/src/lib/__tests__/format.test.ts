import { describe, expect, it } from 'vitest'
import { fmtSize, monthBounds, readMoney, yen, yenText } from '../format.js'

describe('金額の文字', () => {
  it('負の数は △ を付け、文の中では円を付ける', () => {
    expect(yenText(1234567)).toBe('1,234,567')
    expect(yenText(-1234)).toBe('△1,234')
    expect(yen(0)).toBe('0円')
  })
})

describe('打たれた金額', () => {
  const value = (t: string, negative = false) => readMoney(t, negative).value
  const problem = (t: string, negative = false) => readMoney(t, negative).problem

  it('全角・区切り・円記号・貼り付けた文字をそのまま受ける', () => {
    for (const t of ['1234', '1,234', '￥1,234', '１，２３４円', ' 1 234 ', '1,234.00', '1234.'])
      expect(readMoney(t), t).toMatchObject({ value: 1234, problem: null })
  })

  it('数字が無ければ null', () => {
    for (const t of ['', '円', 'abc'])
      expect(readMoney(t), t).toEqual({ value: null, problem: null, raw: false })
  })

  it('負の数は、許した欄でだけ受ける。ほかの欄では、正の額にせずに断る', () => {
    for (const t of ['-1,234', '−1234', '△1,234', '▲1234', 'ー1234']) {
      expect(value(t, true), t).toBe(-1234)
      expect(readMoney(t), t).toMatchObject({
        value: null,
        problem: 'マイナスの額は入れられません',
      })
    }
  })

  it('1円より小さい額は、点を落とさずに断る', () => {
    expect(readMoney('1.5')).toMatchObject({
      value: null,
      problem: '1円より小さい額は入れられません',
    })
    expect(problem('1,234.56')).not.toBeNull()
  })

  it('式を計算する（掛け算と割り算が先、1円未満は切り捨て）', () => {
    expect([
      value('1,200+300'),
      value('１２００＋３００'),
      value('1000-200×2'),
      value('1980*1.1'),
      value('1100/1.1'),
      value('10000÷3'),
    ]).toEqual([1500, 1500, 600, 2178, 1000, 3333])
    // 打っている途中の、まだ数の続いていない記号
    expect([value('1200+'), value('1200+300*')]).toEqual([1200, 1500])
    expect(value('-500+200', true)).toBe(-300)
    expect([problem('100-200'), problem('100/0')]).toEqual([
      '答えがマイナスになります',
      '計算できません',
    ])
  })

  it('かっこの中を先に計算する。かっこを落として、黙って違う額にしない', () => {
    expect([
      value('(1000+500)*1.1'),
      value('（１０００＋５００）×１．１'),
      value('2*(300+(400-100))'),
      value('-(200+300)', true),
    ]).toEqual([1650, 1650, 1200, -500])
    // 打っている途中
    expect([readMoney('('), readMoney('(1000'), readMoney('(1000+500')]).toMatchObject([
      { value: null, raw: true },
      { value: 1000, raw: true },
      { value: 1500, raw: true },
    ])
    // 数と数のあいだに記号が無ければ、つなげて1つの数にしない
    expect([problem('1,200（税込1,320）'), problem('2(300)')]).toEqual([
      '計算できません',
      '計算できません',
    ])
    expect(value('1,200（税込）')).toBe(1200)
  })

  it('掛け算の % は割合にし、ほかの % は断る', () => {
    expect([value('1000*10%'), value('１，９８０×８％'), value('(1000+500)*1.5%')]).toEqual([
      100, 158, 22,
    ])
    expect([problem('1000+10%'), problem('10%')]).toEqual(['計算できません', '計算できません'])
  })

  it('表計算から写した「(1,234)」は、マイナスの額', () => {
    expect(value('(1,234)', true)).toBe(-1234)
    expect(problem('(1,234)')).toBe('マイナスの額は入れられません')
  })

  it('長すぎる数は12桁で切る（1兆円未満）', () => {
    expect(value('9'.repeat(20))).toBe(999_999_999_999)
    expect(problem('999999999999+1')).toBe('額が大きすぎます')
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
