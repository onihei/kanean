import { describe, expect, it } from 'vitest'
import { wrapText } from '../textWrap.js'

/** 全角を2、半角を1とする幅。 */
const measure = (s: string): number => [...s].reduce((w, c) => w + (/[!-~ ]/.test(c) ? 1 : 2), 0)
const wrap = (s: string, width: number) => wrapText(s, width, measure)

describe('wrapText', () => {
  it('幅いっぱいで折り返し、改行と空行はそのまま残す', () => {
    expect(wrap('請求書の件名です', 8)).toEqual(['請求書の', '件名です'])
    expect(wrap('一行目\n\n三行目', 20)).toEqual(['一行目', '', '三行目'])
  })
  it('句読点や閉じ括弧を行の頭に、開き括弧を行の終わりに置かない', () => {
    expect(wrap('ありがとう。です', 10)).toEqual(['ありがと', 'う。です'])
    expect(wrap('保守費用（年額）', 10)).toEqual(['保守費用', '（年額）'])
  })
  it('英数字の続きは途中で切らない。1行に入らないときだけ切る', () => {
    expect(wrap('型番 ABC-123 一式', 10)).toEqual(['型番', 'ABC-123 一', '式'])
    expect(wrap('ABCDEFGHIJKLMN', 6)).toEqual(['ABCDEF', 'GHIJKL', 'MN'])
  })
})
