import { describe, it, expect } from 'vitest'
import iconv from 'iconv-lite'
import { decodeCsv, parseAmount, parseDateIso, toHankaku } from '../normalize.js'

describe('normalize', () => {
  it('toHankaku: 全角英数記号・スペース', () => {
    expect(toHankaku('１，３３２円')).toBe('1,332円')
    expect(toHankaku('ＥＴＣ　京浜')).toBe('ETC 京浜')
  })

  it.each([
    ['193,945', 193945],
    ['１，３３２円', 1332],
    ['￥1,080', 1080],
    ['\\1,080', 1080], // Shift_JIS の円記号
    ['-1,200', -1200],
    ['△1,200', -1200],
    ['▲ 1,200', -1200],
    ['(1,200)', -1200],
    ['+500', 500],
    ['1200.00', 1200],
    ['', 0],
    [null, 0],
  ])('parseAmount: %s', (text, amount) => {
    expect(parseAmount(text)).toBe(amount)
  })

  it.each(['100円分', '1回払い', 'abc', '---', '2026/05/01'])(
    'parseAmount: 金額でない「%s」は止める',
    (text) => {
      expect(() => parseAmount(text)).toThrow(RangeError)
    },
  )

  it.each([
    ['2026/5/11', '2026-05-11'],
    ['2026/05/01', '2026-05-01'],
    ['2026年6月10日', '2026-06-10'],
    ['2026-05-01', '2026-05-01'],
    ['2026.05.01', '2026-05-01'],
    ['20260501', '2026-05-01'],
    ['2026/05/01 11:28', '2026-05-01'],
    ['2026/05/01(金)', '2026-05-01'],
    ['２０２６／０５／０１', '2026-05-01'],
    ['R8.5.1', '2026-05-01'],
    ['令和8年5月1日', '2026-05-01'],
    ['令和元年5月1日', '2019-05-01'],
    ['8.5.1', null], // 区切りはあるが、年が1桁では和暦とも言い切れない
    ['08/05/01', '2026-05-01'], // 和暦の2桁
    ['080501', '2026-05-01'],
    ['26/05/01', '2026-05-01'],
    ['260501', '2026-05-01'],
    ['2026/02/30', null],
    ['2026/13/01', null],
    ['not a date', null],
    ['', null],
  ])('parseDateIso: %s', (text, iso) => {
    if (iso) expect(parseDateIso(text)).toBe(iso)
    else expect(() => parseDateIso(text)).toThrow(RangeError)
  })

  it('decodeCsv: 文字コードを中身から見分ける', () => {
    expect(decodeCsv(iconv.encode('日付,摘要', 'Shift_JIS'))).toBe('日付,摘要')
    expect(decodeCsv(Buffer.from('日付,摘要', 'utf8'))).toBe('日付,摘要')
    expect(decodeCsv(Buffer.from('\uFEFF取引日', 'utf8'))).toBe('取引日')
  })
})
