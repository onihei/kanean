import type { CsvLayout } from '@kanean/shared'
import { parseCsv } from '@kanean/shared'
import { describe, expect, it } from 'vitest'
import { checkLayout, LayoutError, readRows } from '../layout.js'
import { customFormatId, customSourceType } from '../types.js'

const layout: CsvLayout = {
  header: ['取引日', '摘要', '出金', '入金', '残高', 'メモ'],
  roles: ['date', 'text', 'out', 'in', 'balance', 'text'],
  outValues: [],
}
const read = (l: CsvLayout, lines: string[]) => readRows(l, parseCsv(lines.join('\n')))

describe('CSV の読み方に従って読む', () => {
  it('見出しの次の行から、摘要の列をつないで読む', () => {
    const { rows, errors } = read(layout, [
      '口座,普通 1234567',
      '取引日,摘要,出金,入金,残高,メモ',
      '2026/05/01,振込,,"1,000",5000,4月分',
      '2026/05/02,ＡＴＭ,2000,,3000,',
    ])
    expect(errors).toEqual([])
    expect(rows).toMatchObject([
      {
        txnDate: '2026-05-01',
        amount: 1000,
        direction: 'in',
        balance: 5000,
        description: '振込 4月分',
      },
      { txnDate: '2026-05-02', amount: 2000, direction: 'out', balance: 3000, description: 'ATM' },
    ])
  })

  it('列が増えたり入れ替わったりしても、見出しの名前で読む', () => {
    const { rows } = read(layout, [
      '取引日,出金,入金,残高,取引店,摘要,メモ',
      '2026/05/01,2000,,3000,渋谷,ATM,',
    ])
    expect(rows).toMatchObject([
      { amount: 2000, direction: 'out', balance: 3000, description: 'ATM' },
    ])
  })

  it('見出しの無い、違うファイルは読まない', () => {
    expect(() =>
      read(layout, ['ご利用日,ご利用店名,ご利用金額', '2026/05/01,文具店,1000']),
    ).toThrow(LayoutError)
    expect(() =>
      read(layout, ['ご利用日,ご利用店名,ご利用金額', '2026/05/01,文具店,1000']),
    ).toThrow('この口座の明細にある列（取引日・摘要・出金・入金・残高・メモ）が見つかりません')
  })

  it('取引と分かるのに読めない行は残し、注記・空行・金額の無い行・合計は飛ばす', () => {
    const { rows, errors } = read(layout, [
      '取引日,摘要,出金,入金,残高,メモ',
      '2026/05/01,正常,100,,900,',
      '5月某日,日付が読めない,200,,700,',
      '2026/05/03,金額が読めない,約300,,400,',
      '2026/05/04,残高のお知らせ,,,400,',
      '',
      ',合計,300,,,',
      '※ 手数料は税込です,,,,,',
    ])
    expect(rows.map((r) => r.description)).toEqual(['正常'])
    expect(errors.map((e) => [e.rowNo, e.message])).toEqual([
      [3, '日付として読み取れません: 「5月某日」'],
      [4, '金額として読み取れません: 「約300」'],
    ])
  })

  it('出金の列のマイナスは入金、入金の列のマイナスは出金（取消・組戻し）', () => {
    const { rows } = read(layout, [
      '取引日,摘要,出金,入金,残高,メモ',
      '2026/05/02,取消,-100,,900,',
      '2026/05/03,入金取消,,-200,700,',
    ])
    expect(rows.map((r) => [r.direction, r.amount])).toEqual([
      ['in', 100],
      ['out', 200],
    ])
  })

  it('区分の列で入金と出金を分ける', () => {
    const { rows } = read(
      { header: null, roles: ['date', 'text', 'amount', 'direction'], outValues: ['出金', '引落'] },
      ['2026/05/01,A,1000,出金', '2026/05/02,B,500,入金', '2026/05/03,C,300,引落'],
    )
    expect(rows.map((r) => r.direction)).toEqual(['out', 'in', 'out'])
  })

  it('同じ日・同じ額・同じ摘要の別の取引は、別の明細として残す', () => {
    const { rows } = read(layout, [
      '取引日,摘要,出金,入金,残高,メモ',
      '2026/05/01,自販機,130,,,',
      '2026/05/01,自販機,130,,,',
    ])
    expect(new Set(rows.map((r) => r.dedupHash)).size).toBe(2)
  })
})

describe('読み方の検査', () => {
  it.each([
    [
      '取引日が無い',
      { ...layout, roles: [null, 'text', 'out', 'in'] },
      '取引日の列を選んでください',
    ],
    ['金額が無い', { ...layout, roles: ['date', 'text'] }, '金額の列を選んでください'],
    [
      '年だけで月と日が無い',
      { ...layout, roles: ['year', 'text', 'out'] },
      '取引日の列を選んでください',
    ],
    [
      '区分はあるが、出金を表す値が無い',
      { ...layout, roles: ['date', 'amount', 'direction'] },
      '金額の列を選んでください',
    ],
    ['知らない役割', { ...layout, roles: ['date', 'out', 'tax'] }, '正しくありません'],
    ['形が違う', { header: 'x', roles: 'y' }, '正しくありません'],
    ['空', null, '正しくありません'],
  ])('%s', (_, raw, message) => {
    expect(() => checkLayout(raw)).toThrow(message)
  })
})

describe('customFormatId（厳格な十進パース）', () => {
  it('正の十進整数のみ受理し、指数/16進/先頭ゼロ/空白/符号/小数/0/負は null', () => {
    expect(customFormatId(customSourceType(42))).toBe(42)
    for (const s of [
      'format:7e3',
      'format:0x10',
      'format:01',
      'format: 5 ',
      'format:+5',
      'format:5.0',
      'format:0',
      'format:-1',
      'format:',
      'bank_ufj',
    ]) {
      expect(customFormatId(s)).toBeNull()
    }
  })
})
