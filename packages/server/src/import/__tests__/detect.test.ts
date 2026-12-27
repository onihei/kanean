import type { ColumnRole } from '@kanean/shared'
import iconv from 'iconv-lite'
import { describe, expect, it } from 'vitest'
import { readCsv } from '../detect.js'

/** 実物の並び（見出し・日付の書き方・前置きの行）に合わせた、作り物の明細。 */
const sjis = (lines: string[]) => iconv.encode(lines.join('\r\n'), 'Shift_JIS')
const utf8 = (lines: string[]) => Buffer.from('\uFEFF' + lines.join('\n'), 'utf8')

const read = (file: Buffer) => {
  const { layout, kind, result } = readCsv(file, null)
  const roles: Partial<Record<ColumnRole, number[]>> = {}
  layout.roles.forEach((r, i) => r && (roles[r] = [...(roles[r] ?? []), i]))
  return {
    ...layout,
    kind,
    roles,
    result,
    signed: result?.rows.map((r) => (r.direction === 'in' ? r.amount : -r.amount)),
  }
}

describe('CSV の読み方の推測', () => {
  it('前置きの行があり、日付が YYYYMMDD の銀行', () => {
    const got = read(
      sjis([
        'お客さま口座情報',
        '記号番号,12345-67890121',
        '照会期間,20260501,～,20260531',
        '',
        '取引日,入出金明細ＩＤ,受入金額（円）,払出金額（円）,詳細１,詳細２,現在（貸付）高,',
        '20260501,202605010001,,1100,カード,セブン－イレブン,98900,',
        '20260507,202605070001,330000,,振込,カ）アオバシヨウジ,428900,',
        '20260525,202605250001,,110,料金,振込,428790,',
      ]),
    )
    expect(got.roles).toEqual({ date: [0], in: [2], out: [3], text: [4, 5], balance: [6] })
    expect(got.header?.[2]).toBe('受入金額（円）')
    expect(got.signed).toEqual([-1100, 330000, -110])
    expect(got.result).toMatchObject({
      count: 3,
      from: '2026-05-01',
      to: '2026-05-25',
      totalIn: 330000,
      totalOut: 1210,
      errorCount: 0,
      balanceLinked: true,
    })
    expect(got.result!.rows[1].description).toBe('振込 カ)アオバシヨウジ')
  })

  it('年・月・日が別の列の銀行', () => {
    const got = read(
      sjis([
        '"操作日(年)","操作日(月)","操作日(日)","操作時刻(時)","操作時刻(分)","操作時刻(秒)","取引順番号","摘要","お支払金額","お預り金額","残高","メモ"',
        '"2026","5","1","09","30","00","0000101","Ｖデビット　アマゾン","2980","","97020",""',
        '"2026","5","11","15","02","10","0000201","振込　ミナトショウカイ","","55000","152020","4月分"',
      ]),
    )
    expect(got.roles).toEqual({
      year: [0],
      month: [1],
      day: [2],
      text: [7, 11],
      out: [8],
      in: [9],
      balance: [10],
    })
    expect(got.signed).toEqual([-2980, 55000])
    expect(got.result!.rows[1]).toMatchObject({
      txnDate: '2026-05-11',
      description: '振込 ミナトショウカイ 4月分',
    })
  })

  it('1つの列に入金と出金が入る銀行', () => {
    const got = read(
      sjis([
        '取引日,入出金(円),残高(円),入出金先内容',
        '20260501,-3300,96700,ドメイン更新',
        '20260502,110000,206700,アオバ商事',
      ]),
    )
    expect(got.roles).toEqual({ date: [0], signed: [1], balance: [2], text: [3] })
    expect(got.signed).toEqual([-3300, 110000])
  })

  it('入払区分と和暦の日付（YYMMDD）を使う、法人向けの銀行', () => {
    const got = read(
      sjis([
        '"金融機関コード","金融機関名","支店名","科目","口座番号","口座名","取引日","入払区分","取引区分","取引金額","内他店券金額","振込依頼人名","摘要"',
        '"0005","ミツビシＵＦＪ","シブヤ","普通","1234567","アオバシステム","080501","2","11","1100","0","","テスウリヨウ"',
        '"0005","ミツビシＵＦＪ","シブヤ","普通","1234567","アオバシステム","080511","1","11","330000","0","ミナトシヨウカイ","フリコミ"',
      ]),
    )
    expect(got.roles).toMatchObject({ date: [6], direction: [7], amount: [9] })
    expect(got.outValues).toEqual(['2'])
    expect(got.signed).toEqual([-1100, 330000])
    expect(got.result!.rows[1]).toMatchObject({
      txnDate: '2026-05-11',
      description: 'ミナトシヨウカイ フリコミ',
    })
  })

  it('新しい順に並んだ、日付にピリオドを使う銀行', () => {
    const got = read(
      sjis([
        'お取引日,お引出金額,お預入金額,お取引内容,残高',
        '2026.05.20,1100,,水道局,98900',
        '2026.05.01,,100000,給付金,100000',
      ]),
    )
    expect(got.roles).toEqual({ date: [0], out: [1], in: [2], text: [3], balance: [4] })
    expect(got.result!.balanceLinked).toBe(true)
  })

  it('スマホ決済のアプリ。海外の金額の列と、利用者・番号は読まない', () => {
    const got = read(
      utf8([
        '取引日,出金金額（円）,入金金額（円）,海外出金金額,通貨,変換レート（円）,利用国,取引内容,取引先,取引方法,支払い区分,利用者,取引番号',
        '2026/05/03 11:28,"1,200",-,-,-,-,-,支払い,ブルーボトルコーヒー,残高,-,-,0123456789',
        '2026/05/01 09:00,-,"10,000",-,-,-,-,チャージ,普通預金,銀行口座,-,-,0123456780',
      ]),
    )
    expect(got.roles).toEqual({ date: [0], out: [1], in: [2], text: [7, 8] })
    expect(got.kind).toBe('bank')
    expect(got.signed).toEqual([-1200, 10000])
    expect(got.result!.rows[0].description).toBe('支払い ブルーボトルコーヒー')
  })

  it('カード。利用額はプラスでも出金。日付の無い現地通貨の行と、合計の行は読まない', () => {
    const got = read(
      utf8([
        '"利用日","利用店名・商品名","利用者","支払方法","利用金額","支払手数料","支払総額","5月支払金額","6月繰越残高","新規サイン"',
        '"2026/04/03","ＡＷＳ","本人","1回払い","5200","0","5200","5200","0","*"',
        '"","現地利用額　３３．２０　変換レート　１５６．６","","","","","","","",""',
        '"2026/04/09","ヨドバシカメラ　返品","本人","1回払い","-1980","0","-1980","-1980","0","*"',
        '"","合計","","","3220","0","3220","3220","0",""',
      ]),
    )
    expect(got.roles).toEqual({ date: [0], text: [1], out: [4] })
    expect(got.signed).toEqual([-5200, 1980])
    expect(got.result).toMatchObject({ count: 2, errorCount: 0, balanceLinked: null })
  })

  it('払戻額の列があるカード', () => {
    const got = read(
      sjis([
        '利用年月日,利用箇所,ご利用額,払戻額,ご請求額（うち手数料・利息）',
        '2026/05/01,ＪＲ東日本,14000,,14000',
        '2026/05/02,ＪＲ東日本　払戻,,13000,-13000',
        '2026/05/03,駅ビル,800,,800',
      ]),
    )
    expect(got.roles).toMatchObject({ date: [0], text: [1], out: [2], in: [3] })
    expect(got.kind).toBe('card')
    expect(got.signed).toEqual([-14000, 13000, -800])
  })

  it('明細の前に、支払日や合計額が並ぶカード', () => {
    const got = read(
      sjis([
        '"会員番号","****-1234"',
        '"今回のお支払日","2026/06/10"',
        '"今回のお支払金額合計(￥)","6,180"',
        '',
        '"ご利用者","カテゴリ","ご利用日","ご利用先など","ご利用金額(￥)","支払区分","今回回数","訂正サイン","お支払い金額(￥)","国内／海外","摘要","備考"',
        '"青葉","買物","2026/04/28","文具店","1,080","１","","","1,080","国内","",""',
        '"青葉","買物","2026/05/06","クラウドサービス","5,100","１","","","5,100","国内","",""',
      ]),
    )
    expect(got.roles).toMatchObject({ date: [2], text: [3], out: [4] })
    expect(got.roles.direction).toBeUndefined()
    expect(got.signed).toEqual([-1080, -5100])
  })

  it('見出しの無いカード。家族カードの名前の行と、最後の合計の行は読まない', () => {
    const got = read(
      sjis([
        '青葉　太郎　様,4980-****-****-****,ゴールドカード',
        '2026/04/03,ﾖﾄﾞﾊﾞｼｶﾒﾗ,12800,１,１,12800,',
        '2026/04/10,ＡＭＡＺＯＮ．ＣＯ．ＪＰ,3980,１,１,3980,',
        '2026/04/12,タクシー,2100,１,１,2100,',
        ',,,,,18880,',
      ]),
    )
    expect(got.header).toBeNull()
    expect(got.kind).toBe('card')
    expect(got.roles).toMatchObject({ date: [0], text: [1], out: [2] })
    expect(got.signed).toEqual([-12800, -3980, -2100])
    expect(got.result!.errorCount).toBe(0)
  })

  it('見出しの無い銀行は、残高のつながりで入金と出金を見分ける', () => {
    const got = read(
      sjis([
        '2026/05/01,振込,330000,,1330000',
        '2026/05/02,ATM,,20000,1310000',
        '2026/05/03,水道局,,4400,1305600',
      ]),
    )
    expect(got.roles).toEqual({ date: [0], text: [1], in: [2], out: [3], balance: [4] })
    expect(got.result!.balanceLinked).toBe(true)
  })

  it('知らない言葉の見出しでも、見出しとして覚える', () => {
    const got = read(
      utf8([
        'Datum,Omschrijving,Bedrag',
        '2026-05-01,Hosting,-1200',
        '2026-05-03,Factuur 12,55000',
      ]),
    )
    expect(got.header).toEqual(['Datum', 'Omschrijving', 'Bedrag'])
    expect(got.roles).toEqual({ date: [0], text: [1], signed: [2] })
  })

  it('取引が見分けられないファイルでは、役割を決めずにもとの行を返す', () => {
    const { layout, sample, result } = readCsv(utf8(['品名,単価', 'ノート,200']), null)
    expect(layout.roles).toEqual([null, null])
    expect(sample).toEqual([
      ['品名', '単価'],
      ['ノート', '200'],
    ])
    expect(result).toBeNull()
  })

  it('空のファイル', () => {
    expect(readCsv(Buffer.alloc(0), null)).toMatchObject({ sample: [], result: null })
  })
})

describe('役割を選び直したとき', () => {
  const file = utf8([
    '日付,内容,金額,種別',
    '2026/05/01,文具,1000,支出',
    '2026/05/02,売上,5000,収入',
  ])

  it('区分の列を選ぶと、出てくる値を返し、出金を表す値は推測する', () => {
    const { layout } = readCsv(file, null)
    const { directions, result } = readCsv(file, {
      ...layout,
      roles: ['date', 'text', 'amount', 'direction'],
      outValues: [],
    })
    expect(directions).toEqual(['収入', '支出'].sort())
    expect(result!.rows.map((r) => r.direction)).toEqual(['out', 'in'])
  })

  it('金額の列を外すと、結果は出ない', () => {
    const { layout } = readCsv(file, null)
    expect(readCsv(file, { ...layout, roles: ['date', 'text', null, null] })).toMatchObject({
      lacking: ['金額'],
      result: null,
    })
  })
})
