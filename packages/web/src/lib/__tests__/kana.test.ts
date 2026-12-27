import { describe, expect, it } from 'vitest'
import { matcher, ranker, readRomaji, searchTarget } from '../kana.js'

const hits = (query: string, ...parts: string[]) => matcher(query)(searchTarget(...parts))

describe('科目などの候補検索', () => {
  it('漢字・かな・カナ・ローマ字のどれでも当たる', () => {
    for (const q of ['旅費', 'りょひ', 'リョヒ', 'ryohi', 'RYOHI', 'ｒｙｏｈｉ', 'ﾘｮﾋ'])
      expect(hits(q, '旅費交通費', 'りょひこうつうひ'), q).toBe(true)
    expect(hits('shoumou', '旅費交通費', 'りょひこうつうひ')).toBe(false)
  })

  it('長音のゆれを同じに見る', () => {
    for (const q of ['koutsuu', 'kotsu', 'こうつう'])
      expect(hits(q, '旅費交通費', 'りょひこうつうひ'), q).toBe(true)
  })

  it('空白で区切った語はすべて含むものだけ', () => {
    expect(hits('普通 ufj', '普通預金', 'UFJ銀行')).toBe(true)
    expect(hits('普通 shinsei', '普通預金', 'UFJ銀行')).toBe(false)
  })

  it('打ちかけの子音は、その先に来るかなで絞り込む', () => {
    for (const q of ['s', 'sh', 'sho', 'shoum', 'shoumouh'])
      expect(hits(q, '消耗品費', 'しょうもうひんひ'), q).toBe(true)
    expect(hits('shoumouk', '消耗品費', 'しょうもうひんひ')).toBe(false)
    expect(hits('gen', '現金', 'げんきん')).toBe(true)
    expect(hits('jen', '現金', 'げんきん')).toBe(false)
  })

  it('ローマ字を読む', () => {
    const read = (text: string) => readRomaji(text)?.kana
    expect(
      ['kkaigi', 'konna', 'hannbai', 'annai', "kin'yuu", 'matcha', 'chekku'].map(read),
    ).toEqual(['っかいぎ', 'こんな', 'はんばい', 'あんない', 'きんゆう', 'まっちゃ', 'ちぇっく'])
    expect(readRomaji('kinsh')).toEqual({ kana: 'きん', next: 'し' })
    expect(readRomaji('kin')?.next).toContain('ん')
    expect(['ufj', 'jcb', 'smbc', 'paypay', 'constructor'].map(readRomaji)).toEqual([
      null,
      null,
      null,
      null,
      null,
    ])
  })

  it('ローマ字で読めないつづりは、名前の中のつづりとして探す', () => {
    expect(hits('ufj', '売掛金', 'うりかけきん')).toBe(false)
    const rank = (query: string, ...parts: string[]) => ranker(query)(searchTarget(...parts))
    expect(rank('ufj', '普通預金', 'ふつうよきん', '三菱UFJ銀行')).toBe(0)
    expect(rank('uf', '売掛金', 'うりかけきん')).toBeNull()
  })

  it('濁点のゆれでも見つかる', () => {
    for (const q of ['みはらい', 'miharai', 'ミバライ'])
      expect(hits(q, '未払金', 'みばらいきん'), q).toBe(true)
    expect(ranker('みはらい')(searchTarget('未払金', 'みばらいきん'))).toBeNull()
    expect(ranker('みはらい', true)(searchTarget('未払金', 'みばらいきん'))).toBe(0)
  })

  it('語の頭から当たるものを先にする', () => {
    const rank = (query: string, ...parts: string[]) => ranker(query)(searchTarget(...parts))
    expect(rank('gai', '外注工賃', 'がいちゅうこうちん')).toBe(0)
    expect(rank('gai', '損害保険料', 'そんがいほけんりょう')).toBe(1)
    expect(rank('shin', '新聞図書費', 'しんぶんとしょひ')).toBe(0)
    expect(rank('hoken gai', '損害保険料', 'そんがいほけんりょう')).toBe(2)
    expect(rank('', '現金', 'げんきん')).toBe(0)
  })

  it('ローマ字は、打っていない拗音には当てない', () => {
    expect(hits('kaigi', '会議費', 'かいぎひ')).toBe(true)
    expect(hits('kaigi', '開業費', 'かいぎょうひ')).toBe(false)
    expect(hits('kaigyo', '開業費', 'かいぎょうひ')).toBe(true)
  })
})
