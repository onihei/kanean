import iconv from 'iconv-lite'
import { describe, expect, it } from 'vitest'
import { detectJournalLayout, lackingColumns } from '../columns.js'
import { journalRows, readJournal, type ReadEntry } from '../read.js'

const read = (text: string | Buffer) => {
  const rows = journalRows(typeof text === 'string' ? Buffer.from(text) : text)
  const layout = detectJournalLayout(rows)
  return { layout, ...readJournal(layout, rows) }
}
/** 仕訳を「日付 摘要: 借方科目 金額 / 貸方科目 金額」の形にする。 */
const brief = (e: ReadEntry) =>
  `${e.date} ${e.text}: ${(['debit', 'credit'] as const)
    .map((side) =>
      e.lines
        .filter((l) => l.side === side)
        .map((l) => `${l.account}${l.sub ? `(${l.sub})` : ''} ${l.amount}`)
        .join('・'),
    )
    .join(' / ')}`

describe('1行に借方と貸方が並ぶ仕訳帳', () => {
  const HEAD =
    '"取引No","取引日","借方勘定科目","借方補助科目","借方部門","借方取引先","借方税区分","借方インボイス","借方金額(円)","借方税額","貸方勘定科目","貸方補助科目","貸方部門","貸方取引先","貸方税区分","貸方インボイス","貸方金額(円)","貸方税額","摘要","仕訳メモ","タグ","作成日時"'

  it('取引番号の同じ行を1つの仕訳にまとめる', () => {
    const { layout, entries, errors } = read(
      [
        HEAD,
        '1,2025/04/10,通信費,,,青葉通信,課税仕入 10%,,"5,500",500,普通預金,青葉銀行,,,対象外,,"8,800",0,4月分,,,2025/04/11 10:00:00',
        '1,2025/04/10,水道光熱費,,,,課税仕入 10%,,3300,300,,,,,,,,,,,,2025/04/11 10:00:00',
        '2,2025/04/30,普通預金,青葉銀行,,,対象外,,110000,,売上高,,制作,株式会社みなと,課税売上 10% 五種,,110000,10000,サイト制作,確認済み,,2025/05/01 10:00:00',
      ].join('\r\n'),
    )
    expect(errors).toEqual([])
    expect(entries.map(brief)).toEqual([
      '2025-04-10 4月分: 通信費 5500・水道光熱費 3300 / 普通預金(青葉銀行) 8800',
      '2025-04-30 サイト制作: 普通預金(青葉銀行) 110000 / 売上高 110000',
    ])
    expect(entries[1]).toMatchObject({ rowNo: 4, slip: '2', memo: '確認済み' })
    expect(entries[1].lines[1]).toEqual({
      side: 'credit',
      account: '売上高',
      sub: '',
      partner: '株式会社みなと',
      department: '制作',
      tax: '課税売上 10% 五種',
      amount: 110000,
    })
    expect(layout.roles[9]).toBeNull() // 税額は使わない
    expect(layout.roles.at(-1)).toBeNull() // 作成日時は取引日ではない
  })

  it('番号の無い仕訳帳は、貸借がそろうまでを1つの仕訳とみなす', () => {
    const { entries, errors } = read(
      [
        '日付,借方科目,借方金額,貸方科目,貸方金額,摘要',
        '2025/1/6,消耗品費,1000,現金,1000,文具',
        '2025/1/6,消耗品費,1000,現金,1000,文具',
        '2025/1/7,地代家賃,80000,普通預金,80330,家賃',
        '2025/1/7,支払手数料,330,,,',
      ].join('\n'),
    )
    expect(errors).toEqual([])
    expect(entries.map(brief)).toEqual([
      '2025-01-06 文具: 消耗品費 1000 / 現金 1000',
      '2025-01-06 文具: 消耗品費 1000 / 現金 1000',
      '2025-01-07 家賃: 地代家賃 80000・支払手数料 330 / 普通預金 80330',
    ])
    expect(new Set(entries.map((e) => e.hash)).size).toBe(3) // 同じ仕訳が2つあっても、別の仕訳
  })

  it('諸口を相手にして何行にも分けた仕訳を、1つに戻す', () => {
    const { entries } = read(
      [
        '日付,借方勘定科目,貸方勘定科目,金額,摘要',
        '2025/2/28,給料賃金,諸口,250000,2月分',
        '2025/2/28,諸口,預り金,12000,源泉所得税',
        '2025/2/28,諸口,普通預金,238000,差引支給',
        '2025/3/1,雑費,現金,500,',
      ].join('\n'),
    )
    expect(entries.map(brief)).toEqual([
      '2025-02-28 2月分／源泉所得税／差引支給: 給料賃金 250000 / 預り金 12000・普通預金 238000',
      '2025-03-01 : 雑費 500 / 現金 500',
    ])
  })

  it('摘要が無ければ、取引先と品目で補う', () => {
    const { entries } = read(
      [
        '[表題行],日付,伝票番号,決算整理仕訳,借方勘定科目,借方取引先,借方品目,借方金額,借方税区分,貸方勘定科目,貸方取引先,貸方品目,貸方金額,貸方税区分,摘要',
        '[明細行],2025-05-02,12,,旅費交通費,青葉タクシー,移動,2200,課対仕入10%,現金,,,2200,対象外,',
      ].join('\n'),
    )
    expect(entries.map(brief)).toEqual([
      '2025-05-02 青葉タクシー 移動: 旅費交通費 2200 / 現金 2200',
    ])
  })

  it('マイナスの金額は、反対側に直す', () => {
    const { entries } = read(
      [
        '日付,借方勘定科目,借方金額,貸方勘定科目,貸方金額,摘要',
        '2025/6/1,売上高,,売掛金,,空',
        '2025/6/2,消耗品費,-1200,未払金,-1200,返品',
      ].join('\n'),
    )
    expect(entries.map(brief)).toEqual(['2025-06-02 返品: 未払金 1200 / 消耗品費 1200'])
  })

  it('読み取れない行のある仕訳は取り込まず、行番号と理由を返す', () => {
    const { entries, errors } = read(
      [
        '日付,借方勘定科目,借方金額,貸方勘定科目,貸方金額,摘要',
        '2025/13/1,雑費,100,現金,100,a',
        '2025/7/1,雑費,百円,現金,100,b',
        '2025/7/2,雑費,100,現金,90,c',
        '2025/7/3,,100,現金,100,d',
        '合計,,300,,300,',
      ].join('\n'),
    )
    expect(entries).toEqual([])
    expect(errors.map((e) => [e.rowNo, e.message])).toEqual([
      [2, '日付として読み取れません: 「2025/13/1」'],
      [3, '金額として読み取れません: 「百円」'],
      [4, '借方と貸方の合計が合いません（借方 100円・貸方 90円）'],
      [5, '借方に金額がありますが、科目がありません'],
    ])
  })
})

describe('番号で始まる、見出しの無い仕訳帳', () => {
  it('行の役目を表す番号で、複数行の仕訳をまとめる（Shift_JIS）', () => {
    const line = (flag: string, date: string, debit: string, credit: string, text: string) =>
      `"${flag}","1","","${date}",${debit},${credit},"${text}","","","3","","","0","0","no"`
    const { layout, entries, errors } = read(
      iconv.encode(
        [
          line(
            '2000',
            'R07/01/06',
            '"通信費","","","課対仕入込10%",1100,100',
            '"未払金","青葉カード","","対象外",1100,0',
            '電話',
          ),
          line(
            '2110',
            'R07/01/31',
            '"給料賃金","","","対象外",200000,0',
            '"","","","対象外",0,0',
            '1月分',
          ),
          line(
            '2100',
            'R07/01/31',
            '"","","","対象外",0,0',
            '"預り金","所得税","","対象外",3000,0',
            '1月分',
          ),
          line(
            '2101',
            'R07/01/31',
            '"","","","対象外",0,0',
            '"普通預金","青葉銀行","","対象外",197000,0',
            '1月分',
          ),
          line(
            '2111',
            '20250201',
            '"普通預金","青葉銀行","","対象外",50000,0',
            '"売掛金","みなと","","対象外",50000,0',
            '入金',
          ),
        ].join('\r\n'),
        'Shift_JIS',
      ),
    )
    expect(layout.header).toBeNull()
    expect(errors).toEqual([])
    expect(entries.map(brief)).toEqual([
      '2025-01-06 電話: 通信費 1100 / 未払金(青葉カード) 1100',
      '2025-01-31 1月分: 給料賃金 200000 / 預り金(所得税) 3000・普通預金(青葉銀行) 197000',
      '2025-02-01 入金: 普通預金(青葉銀行) 50000 / 売掛金(みなと) 50000',
    ])
  })
})

describe('1行に片側だけを書く仕訳帳', () => {
  it('このアプリの仕訳帳の CSV を読む', () => {
    const { entries } = read(
      [
        '仕訳No,日付,摘要,借/貸,勘定科目,補助科目,取引先,部門,税区分,借方,貸方,税額,登録日時,更新日時',
        '31,2025-08-01,"コピー用紙",借,消耗品費,,,,課税仕入 10%,880,,80,2025-08-02 09:00,2025-08-02 09:00',
        '31,2025-08-01,"コピー用紙",貸,現金,,,,対象外,,880,,2025-08-02 09:00,2025-08-02 09:00',
      ].join('\r\n'),
    )
    expect(entries.map(brief)).toEqual(['2025-08-01 コピー用紙: 消耗品費 880 / 現金 880'])
  })

  it('借方・貸方を区分の列で表す形を読む', () => {
    const { entries } = read(
      [
        '伝票日付,伝票番号,貸借区分,勘定科目,金額,摘要',
        '2025/9/1,7,借方,旅費交通費,640,電車',
        '2025/9/1,7,貸方,現金,640,電車',
      ].join('\n'),
    )
    expect(entries.map(brief)).toEqual(['2025-09-01 電車: 旅費交通費 640 / 現金 640'])
  })
})

describe('列の分からない CSV', () => {
  it('表の前に期間などが書いてあっても、表の見出しと取引日の列を見つける', () => {
    const rows = journalRows(
      Buffer.from(
        [
          '口座名義,アオバ タロウ',
          '照会期間,2026.12.01,2026.12.27',
          'お取引日,お引出金額,お預入金額,お取引内容,残高',
          '2026.12.01,,"55,000",給付金,"155,000"',
          '2026.12.03,"1,100",,水道局,"153,900"',
        ].join('\n'),
      ),
    )
    const { header, roles } = detectJournalLayout(rows)
    expect(header).toEqual(['お取引日', 'お引出金額', 'お預入金額', 'お取引内容', '残高'])
    expect(roles[0]).toBe('date')
    expect(lackingColumns(roles)).toEqual(['借方の科目', '貸方の科目', '金額'])
  })

  it('足りない列を返す', () => {
    const rows = journalRows(
      Buffer.from(
        ['いつ,どこへ,どこから,いくら,なに', '2025/1/6,消耗品費,現金,1000,文具'].join('\n'),
      ),
    )
    const layout = detectJournalLayout(rows)
    expect(layout.header).toEqual(['いつ', 'どこへ', 'どこから', 'いくら', 'なに'])
    expect(lackingColumns(layout.roles)).toEqual(['借方の科目', '貸方の科目', '金額'])
    const { entries } = readJournal(
      {
        header: layout.header,
        roles: ['date', 'debit.account', 'credit.account', 'amount', 'text'],
      },
      rows,
    )
    expect(entries.map(brief)).toEqual(['2025-01-06 文具: 消耗品費 1000 / 現金 1000'])
  })
})
